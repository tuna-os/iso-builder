package main

import (
	"fmt"
	"sync"
)

// driveProbe identifies one asynchronous managed-drive check so stale
// completions from an earlier selection or drive refresh can be discarded.
type driveProbe struct {
	drive Drive
	epoch uint64
}

// driveProbeResult carries the validated outcome of a managed-drive probe back
// to the UI layer once the selection state confirms the probe is still current.
type driveProbeResult struct {
	drive     Drive
	isManaged bool
	output    string
}

// driveSelectionState owns the discovered drive inventory, selection epoch, and
// managed-drive status independently of Fyne widgets.
type driveSelectionState struct {
	mu      sync.Mutex
	drives  []Drive
	epoch   uint64
	managed bool
}

// beginRefresh advances the selection epoch and clears the managed status so
// any in-flight managed-drive probe cannot commit against a refreshed list.
func (s *driveSelectionState) beginRefresh() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.epoch++
	s.managed = false
}

// setDrives replaces the known drive inventory and returns the formatted
// display labels for the drive selector.
func (s *driveSelectionState) setDrives(found []Drive) []string {
	s.mu.Lock()
	s.drives = append([]Drive(nil), found...)
	drives := append([]Drive(nil), s.drives...)
	s.mu.Unlock()
	return driveLabels(drives)
}

// refresh invalidates any in-flight probe, queries list for current write
// targets, and updates the stored inventory on success.
func (s *driveSelectionState) refresh(list func() ([]Drive, error)) ([]string, error) {
	s.beginRefresh()
	found, err := list()
	if err != nil {
		return nil, err
	}
	return s.setDrives(found), nil
}

// driveAt returns the discovered drive at idx, or false if idx is out of range.
func (s *driveSelectionState) driveAt(idx int) (Drive, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if idx < 0 || idx >= len(s.drives) {
		return Drive{}, false
	}
	return s.drives[idx], true
}

// isManaged reports whether the currently-selected drive is already
// tacklebox-managed.
func (s *driveSelectionState) isManaged() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.managed
}

// beginProbe advances the selection epoch for the drive at idx, clears the
// previous managed status while probing, and returns a probe token.
func (s *driveSelectionState) beginProbe(idx int) (driveProbe, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if idx < 0 || idx >= len(s.drives) {
		return driveProbe{}, false
	}
	s.epoch++
	s.managed = false
	return driveProbe{
		drive: s.drives[idx],
		epoch: s.epoch,
	}, true
}

// applyProbe commits a completed managed-drive probe when the current drive
// selection and refresh epoch still match the probe token.
func (s *driveSelectionState) applyProbe(probe driveProbe, currentIdx int, isManaged bool) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	currentPath := ""
	if currentIdx >= 0 && currentIdx < len(s.drives) {
		currentPath = s.drives[currentIdx].Path
	}
	if !selectionIsCurrent(probe.drive.Path, currentPath, probe.epoch, s.epoch) {
		return false
	}
	s.managed = isManaged
	return true
}

// startProbe begins a managed-drive check for the drive at idx, invokes onStart
// before launching probeFn asynchronously, and delivers current results via
// dispatch to onResult.
func (s *driveSelectionState) startProbe(
	idx int,
	onStart func(Drive),
	probeFn func(path string) (bool, string),
	dispatch func(func()),
	currentIdx func() int,
	onResult func(driveProbeResult),
) bool {
	probe, ok := s.beginProbe(idx)
	if !ok {
		return false
	}
	if onStart != nil {
		onStart(probe.drive)
	}
	go func() {
		isManaged, out := probeFn(probe.drive.Path)
		dispatch(func() {
			if !s.applyProbe(probe, currentIdx(), isManaged) {
				return
			}
			if onResult != nil {
				onResult(driveProbeResult{
					drive:     probe.drive,
					isManaged: isManaged,
					output:    out,
				})
			}
		})
	}()
	return true
}

func driveLabels(drives []Drive) []string {
	names := make([]string, len(drives))
	for i, d := range drives {
		names[i] = driveLabel(d)
	}
	return names
}

func driveLabel(d Drive) string {
	if d.Model != "" {
		return fmt.Sprintf("%s  —  %s  (%s)", d.Path, d.Model, d.SizeH)
	}
	return fmt.Sprintf("%s  —  %s", d.Path, d.SizeH)
}
