// tacklebox-app is the native, cross-platform companion to the browser ISO
// builder (../app): instead of building a downloadable ISO in-browser, it
// writes a persistent, updatable multi-boot drive directly to a USB stick,
// using the real tacklebox binary — the actual differentiator over a
// plain ISO burner (see tuna-os/iso-builder#3).
//
// Execution is platform-specific (executeTacklebox, implemented in
// exec_linux.go/exec_darwin.go/exec_windows.go): Linux runs tacklebox
// directly, since it already has the real Linux kernel bootc install
// needs; macOS and Windows both boot/attach a real Linux environment
// first (a bundled QEMU VM on macOS, WSL2 on Windows) and run the same
// tacklebox flow inside it — see tuna-os/tacklebox#106/#107/#108 for why
// that's necessary rather than a native reimplementation.
package main

import (
	"fmt"
	"strings"

	"fyne.io/fyne/v2"
	"fyne.io/fyne/v2/app"
	"fyne.io/fyne/v2/canvas"
	"fyne.io/fyne/v2/container"
	"fyne.io/fyne/v2/dialog"
	"fyne.io/fyne/v2/theme"
	"fyne.io/fyne/v2/widget"
)

func main() {
	a := app.NewWithID("org.tunaos.tacklebox-app")
	a.Settings().SetTheme(adwaitaTheme{}) // GNOME/Adwaita look + readable log
	w := a.NewWindow("TunaOS ISO Builder")
	w.Resize(fyne.NewSize(560, 640))

	status := widget.NewLabel("")
	status.Wrapping = fyne.TextWrapWord

	// imageList replaces a plain text dropdown with a real card per
	// entry — logo, name, and a short description — so a catalog
	// spanning multiple projects (TunaOS's own images, plus curated
	// entries from Project Bluefin/Universal Blue/Zirconium — see
	// catalog.go) reads as "which OS is this" rather than an
	// undifferentiated wall of similar-looking names. widget.Select
	// has no way to render more than plain text per row, hence the
	// switch to widget.List with a custom item template.
	// visible is the currently-shown subset of curatedImages (all of it until
	// the user types in the search box). The list, selection and the build/
	// update actions all index into visible, never curatedImages directly.
	selectedImageIdx := -1
	visible := make([]curatedImage, len(curatedImages))
	copy(visible, curatedImages)

	imageList := widget.NewList(
		func() int { return len(visible) },
		func() fyne.CanvasObject {
			icon := canvas.NewImageFromResource(nil)
			icon.FillMode = canvas.ImageFillContain
			icon.SetMinSize(fyne.NewSize(32, 32))
			name := widget.NewLabelWithStyle("", fyne.TextAlignLeading, fyne.TextStyle{Bold: true})
			sub := widget.NewLabel("")
			sub.Wrapping = fyne.TextWrapWord
			sub.TextStyle = fyne.TextStyle{Italic: true}
			return container.NewBorder(nil, nil, icon, nil,
				container.NewVBox(name, sub))
		},
		func(id widget.ListItemID, obj fyne.CanvasObject) {
			img := visible[id]
			row := obj.(*fyne.Container)
			icon := row.Objects[1].(*canvas.Image)
			icon.Resource = catalogLogo(img.LogoAsset)
			icon.Refresh()
			text := row.Objects[0].(*fyne.Container)
			name := text.Objects[0].(*widget.Label)
			sub := text.Objects[1].(*widget.Label)
			name.SetText(img.Name)
			metadata := img.Org
			if img.Base != "" {
				metadata += " · base: " + img.Base
			}
			if img.Desktop != "" && img.Desktop != "unknown" {
				metadata += " · DE: " + img.Desktop
			}
			sub.SetText(metadata + " — " + img.Description)
		},
	)
	imageList.OnSelected = func(id widget.ListItemID) { selectedImageIdx = id }
	imageList.OnUnselected = func(widget.ListItemID) { selectedImageIdx = -1 }
	imageListScroll := container.NewScroll(imageList)
	imageListScroll.SetMinSize(fyne.NewSize(540, 220))

	// searchEntry filters the catalog by free text or base:/de:/arch: tokens.
	// It also accepts oci://, docker://, and ghcr:// image references directly,
	// which is useful for testing an image before it earns a curated entry.
	searchEntry := widget.NewEntry()
	searchEntry.PlaceHolder = "Search, or paste oci://registry/repo:tag…"
	searchEntry.OnChanged = func(q string) {
		filtered, err := filterCatalog(curatedImages, q)
		if err != nil {
			status.SetText("Image search: " + err.Error())
			visible = visible[:0]
		} else {
			visible = filtered
			if len(filtered) == 1 && strings.Contains(strings.ToLower(q), "://") {
				selectedImageIdx = 0
				status.SetText("Custom image ready — choose a drive and an action.")
			} else {
				selectedImageIdx = -1
			}
		}
		imageList.UnselectAll()
		imageList.Refresh()
		imageList.ScrollToTop()
	}
	searchBox := container.NewBorder(nil, nil, widget.NewIcon(theme.SearchIcon()), nil, searchEntry)

	driveSelect := widget.NewSelect(nil, func(string) {})
	driveSelect.PlaceHolder = "Choose a drive"
	driveState := &driveSelectionState{}

	driveInfo := widget.NewLabel("")
	driveInfo.Wrapping = fyne.TextWrapWord

	refreshDrives := func() {
		names, err := driveState.refresh(SafeWriteTargets)
		if err != nil {
			status.SetText("Could not list drives: " + err.Error())
			return
		}
		driveSelect.Options = names
		driveSelect.Refresh()
		if len(names) == 0 {
			status.SetText("No safe drives found. Plug in a USB drive and click Refresh.")
		} else {
			status.SetText(fmt.Sprintf("%d drive(s) available — select one to see its status.", len(names)))
		}
	}

	refreshBtn := widget.NewButton("Refresh drives", refreshDrives)

	progress := widget.NewProgressBarInfinite()
	progress.Hide()

	log := widget.NewMultiLineEntry()
	log.TextStyle = fyne.TextStyle{Monospace: true} // terminal feel (Adwaita Mono via theme)
	log.Disable()                                   // read-only; theme gives it a legible colour
	logScroll := container.NewScroll(log)
	logScroll.SetMinSize(fyne.NewSize(540, 200))

	// busyGuard disables every button that mutates or reads a drive while
	// an operation is running, shows the progress bar, and returns a
	// "done" callback that undoes both — shared by every action below
	// (build/add/verify/update/remove) so there's exactly one place that
	// decides what "an operation is in flight" means for the UI, and a
	// user can't e.g. click Update while a build is still running.
	// allActionButtons is populated once every button exists (Go closures
	// capture variables by reference, not value, so busyGuard reads
	// whatever allActionButtons holds at call time — safe here because
	// nothing invokes busyGuard until the event loop starts, well after
	// main() finishes populating it below).
	var allActionButtons []*widget.Button
	busyGuard := func() func() {
		for _, b := range allActionButtons {
			b.Disable()
		}
		progress.Show()
		log.SetText("")
		return func() {
			for _, b := range allActionButtons {
				b.Enable()
			}
			progress.Hide()
		}
	}

	// bootCheckBox offers an optional post-write boot verification (see
	// bootcheck_linux.go — tuna-os/tacklebox#104's "Milestone 5"). Only
	// shown where it's actually supported: the macOS/Windows write paths
	// already run inside a VM/WSL2, so nesting a second boot check there
	// isn't attempted (see bootcheck_darwin.go/bootcheck_windows.go).
	bootCheckBox := widget.NewCheck("Verify by booting in a VM after writing (slower)", nil)
	if !bootCheckSupported() {
		bootCheckBox.Hide()
	}

	// modeSelect chooses what kind of drive to write. Persistent (default) is
	// the desktop app's differentiator — an updatable multi-boot drive with
	// shared storage. Installer environment is an ephemeral live session that
	// autologins and runs the installer to put TunaOS on another disk.
	// (The browser ISO builder only makes installer-environment ISOs — it
	// can't set up persistence — so persistence lives here.)
	const (
		modePersistent = "Persistent multi-boot drive — keeps files, shared storage, updatable"
		modeInstaller  = "Live installer environment — install TunaOS to another disk (nothing persists)"
	)
	modeSelect := widget.NewRadioGroup([]string{modePersistent, modeInstaller}, nil)
	modeSelect.SetSelected(modePersistent)
	isPersistent := func() bool { return modeSelect.Selected != modeInstaller }

	var buildBtn *widget.Button
	buildBtn = widget.NewButton("Initialize managed drive", func() {
		imgIdx := selectedImageIdx
		drive, hasDrive := driveState.driveAt(driveSelect.SelectedIndex())
		if imgIdx < 0 || imgIdx >= len(visible) || !hasDrive {
			dialog.ShowInformation("Missing selection", "Choose both an OS and a drive first.", w)
			return
		}
		img := visible[imgIdx]
		verifyBoot := bootCheckBox.Checked

		persistent := isPersistent()
		managed := driveState.isManaged()
		start := func() {
			done := busyGuard()
			if managed {
				go newController(log, status, w, done).Add(img, drive, verifyBoot, persistent)
			} else {
				go newController(log, status, w, done).Build(img, drive, verifyBoot, persistent)
			}
		}

		// A blank/foreign drive needs the destructive "erase everything"
		// confirmation. An already-managed drive doesn't — adding an OS to
		// it is the whole point of tuna-os/iso-builder#3's default UX, and
		// asking "are you sure you want to erase" would be actively wrong.
		if managed {
			start()
			return
		}
		dialog.ShowConfirm(
			"Initialize managed drive: erase "+drive.Path,
			fmt.Sprintf("Everything on %s (%s) will be permanently erased and replaced with %s.\n\nThis cannot be undone.",
				drive.Path, drive.SizeH, img.Name),
			func(confirmed bool) {
				if confirmed {
					start()
				}
			},
			w,
		)
	})

	verifyBtn := widget.NewButton("Verify", func() {
		drive, hasDrive := driveState.driveAt(driveSelect.SelectedIndex())
		if !hasDrive {
			return
		}
		done := busyGuard()
		go newController(log, status, w, done).Verify(drive)
	})

	updateBtn := widget.NewButton("Update", func() {
		imgIdx := selectedImageIdx
		drive, hasDrive := driveState.driveAt(driveSelect.SelectedIndex())
		if imgIdx < 0 || imgIdx >= len(visible) || !hasDrive {
			dialog.ShowInformation("Missing selection", "Choose an OS above first — Update re-installs it in place.", w)
			return
		}
		img := visible[imgIdx]
		done := busyGuard()
		go newController(log, status, w, done).Update(img, drive, bootCheckBox.Checked, isPersistent())
	})

	removeEnvEntry := widget.NewEntry()
	removeEnvEntry.PlaceHolder = "environment id (see Verify/status output above)"
	removeBtn := widget.NewButton("Remove", func() {
		drive, hasDrive := driveState.driveAt(driveSelect.SelectedIndex())
		envID := removeEnvEntry.Text
		if !hasDrive || envID == "" {
			dialog.ShowInformation("Missing environment id", "Type the environment id to remove (shown in the drive status above).", w)
			return
		}
		dialog.ShowConfirm(
			"Remove "+envID+"?",
			fmt.Sprintf("This removes %s from %s and reclaims its space. Other environments on the drive are untouched.", envID, drive.Path),
			func(confirmed bool) {
				if !confirmed {
					return
				}
				done := busyGuard()
				go newController(log, status, w, done).Remove(envID, drive)
			},
			w,
		)
	})

	allActionButtons = []*widget.Button{buildBtn, refreshBtn, verifyBtn, updateBtn, removeBtn}
	managePanel := container.NewVBox(
		widget.NewLabelWithStyle("Drive status and management", fyne.TextAlignLeading, fyne.TextStyle{Bold: true}),
		container.NewHBox(verifyBtn, updateBtn),
		container.NewBorder(nil, nil, nil, removeBtn, removeEnvEntry),
	)
	managePanel.Hide() // shown only once a managed drive is detected, see OnChanged below

	driveSelect.OnChanged = func(string) {
		driveState.startProbe(
			driveSelect.SelectedIndex(),
			func(drive Drive) {
				driveInfo.SetText("Checking " + drive.Path + "…")
				buildBtn.SetText("Initialize managed drive")
				managePanel.Hide()
			},
			isManagedDrive,
			fyne.Do,
			driveSelect.SelectedIndex,
			func(res driveProbeResult) {
				if res.isManaged {
					driveInfo.SetText("Managed drive — installed environments:\n" + res.output)
					buildBtn.SetText("Add to drive")
					managePanel.Show()
				} else {
					driveInfo.SetText("Blank or foreign drive — initialize it as a persistent managed drive.")
					buildBtn.SetText("Initialize managed drive")
				}
			},
		)
	}

	// viewVMBtn is a debugging escape hatch (tuna-os/iso-builder#12):
	// macOS's write path boots a headless VM, and if something goes
	// wrong inside it in a way that doesn't come through cleanly as an
	// SSH-streamed log line, there was previously no way to just look
	// at what the VM was doing. Deliberately NOT added to
	// allActionButtons — busyGuard disables those during an operation,
	// but this button is meant to be clicked WHILE one is in progress
	// (that's the only time a VM exists to view). Hidden entirely on
	// platforms with nothing to view.
	viewVMBtn := widget.NewButton("View VM console (debug)", func() {
		if err := openVMViewer(); err != nil {
			dialog.ShowError(err, w)
		}
	})
	if !vmViewerSupported() {
		viewVMBtn.Hide()
	}

	content := container.NewVBox(
		widget.NewLabelWithStyle("1. Choose an OS", fyne.TextAlignLeading, fyne.TextStyle{Bold: true}),
		searchBox,
		imageListScroll,
		widget.NewLabelWithStyle("2. Choose a drive", fyne.TextAlignLeading, fyne.TextStyle{Bold: true}),
		container.NewBorder(nil, nil, nil, refreshBtn, driveSelect),
		driveInfo,
		widget.NewLabelWithStyle("3. Manage this drive", fyne.TextAlignLeading, fyne.TextStyle{Bold: true}),
		widget.NewLabel("Persistent multi-boot is the guided default. Choose the live installer environment only for a one-shot install."),
		modeSelect,
		bootCheckBox,
		buildBtn,
		viewVMBtn,
		managePanel,
		progress,
		status,
		widget.NewLabelWithStyle("Log", fyne.TextAlignLeading, fyne.TextStyle{Bold: true}),
		logScroll,
	)
	w.SetContent(content)

	refreshDrives()
	w.ShowAndRun()
}

// newController builds an operation controller whose events are rendered onto
// the Fyne widgets. Events arrive on a background goroutine, so every widget
// touch goes through fyne.Do. done is invoked on EventDone.
func newController(log *widget.Entry, status *widget.Label, w fyne.Window, done func()) *operationController {
	c := &operationController{ports: realOperationPorts()}
	c.emit = func(ev OperationEvent) {
		switch ev.Kind {
		case EventLogLine:
			fyne.Do(func() { log.SetText(log.Text + ev.Text + "\n") })
		case EventStatus:
			fyne.Do(func() { status.SetText(ev.Text) })
		case EventPrerequisiteNeeded:
			// A missing dependency this app knows how to fix (e.g. WSL2 or
			// QEMU — see drive.go): offer a one-click fix, not a dead end.
			prereq := ev.Prereq
			fyne.Do(func() {
				status.SetText(prereq.Message)
				dialog.ShowConfirm("Something's missing", prereq.Message+"\n\nClick \""+prereq.FixLabel+"\" to try fixing it automatically.", func(confirmed bool) {
					if !confirmed {
						return
					}
					fix := newController(log, status, w, func() {})
					go fix.FixPrerequisite(prereq)
				}, w)
			})
		case EventDone:
			fyne.Do(done)
		}
	}
	return c
}

// writeTempRecipe writes a single-env tacklebox recipe and a sibling
// live-customization script. The script is deliberately best effort: it
// records the requested base/desktop and tries the native package manager,
// but never prevents the image from being usable if a package is unavailable.
//
// persistent selects the drive's character:
//   - true  → the "vendor alternative": a persistent, updatable multi-boot
//     drive with a shared ext4 store (modes live+persistent). Files and
//     added environments survive reboots — the desktop app's differentiator
//     over a plain ISO burner (tuna-os/iso-builder#3).
//   - false → a Live installer environment: an ephemeral live session
//     (mode live only, no shared store) that autologins and runs the
//     installer, for installing TunaOS onto another disk. Nothing persists.
