package main

import "errors"

// OperationEventKind classifies an event emitted by operationController.
type OperationEventKind int

const (
	// EventLogLine carries one line of tool output in Text.
	EventLogLine OperationEventKind = iota
	// EventStatus carries a user-visible status string in Text.
	EventStatus
	// EventPrerequisiteNeeded carries the fixable failure in Prereq. The
	// frontend decides how to ask the user whether to repair it.
	EventPrerequisiteNeeded
	// EventDone is emitted exactly once, last, by every controller method.
	EventDone
)

// OperationEvent is a typed progress/state event for a frontend to render.
type OperationEvent struct {
	Kind   OperationEventKind
	Text   string
	Prereq *PrerequisiteError
}

// operationPorts are the platform adapters the controller drives. Keeping them
// as func fields lets tests substitute fakes without a GUI, root or devices.
type operationPorts struct {
	WriteRecipe      func(img curatedImage, persistent bool) (string, error)
	CleanupRecipe    func(path string)
	ExecRecipe       func(subcommand, recipePath, drivePath string, onLine func(string)) error
	ExecArgs         func(drivePath string, argsForDevice func(device string) []string, onLine func(string)) error
	BootCheck        func(drivePath string, onLine func(string)) error
	BootCheckSupport func() bool
}

// realOperationPorts wires the controller to the platform implementations.
func realOperationPorts() operationPorts {
	return operationPorts{
		WriteRecipe:      writeTempRecipe,
		CleanupRecipe:    cleanupTempRecipe,
		ExecRecipe:       executeTacklebox,
		ExecArgs:         runTackleboxArgs,
		BootCheck:        runBootCheck,
		BootCheckSupport: bootCheckSupported,
	}
}

// operationController orchestrates drive operations with no UI dependency.
// Methods are synchronous; callers choose the goroutine. Events are delivered
// to emit on the calling goroutine.
type operationController struct {
	ports operationPorts
	emit  func(OperationEvent)
}

func (c *operationController) log(line string) {
	c.emit(OperationEvent{Kind: EventLogLine, Text: line})
}

func (c *operationController) status(text string) {
	c.emit(OperationEvent{Kind: EventStatus, Text: text})
}

func (c *operationController) done() { c.emit(OperationEvent{Kind: EventDone}) }

// fail reports err as a prerequisite request when fixable, else as status.
func (c *operationController) fail(err error, msg string) {
	var prereq *PrerequisiteError
	if errors.As(err, &prereq) {
		c.emit(OperationEvent{Kind: EventPrerequisiteNeeded, Prereq: prereq})
		return
	}
	c.status(msg)
}

// Build writes a single-env recipe to the drive, erasing it.
func (c *operationController) Build(img curatedImage, drive Drive, verifyBoot, persistent bool) {
	c.recipeCommand("build", "Build", img, drive, verifyBoot, persistent)
}

// Add installs img alongside what is already on a managed drive.
func (c *operationController) Add(img curatedImage, drive Drive, verifyBoot, persistent bool) {
	c.recipeCommand("add", "Add", img, drive, verifyBoot, persistent)
}

// Update re-installs img on the drive in place.
func (c *operationController) Update(img curatedImage, drive Drive, verifyBoot, persistent bool) {
	c.recipeCommand("update", "Update", img, drive, verifyBoot, persistent)
}

func (c *operationController) recipeCommand(subcommand, verb string, img curatedImage, drive Drive, verifyBoot, persistent bool) {
	defer c.done()
	recipe, err := c.ports.WriteRecipe(img, persistent)
	if err != nil {
		c.status("Failed to prepare recipe: " + err.Error())
		return
	}
	defer c.ports.CleanupRecipe(recipe)

	if err := c.ports.ExecRecipe(subcommand, recipe, drive.Path, c.log); err != nil {
		c.fail(err, verb+" failed: "+err.Error())
		return
	}

	if !verifyBoot {
		c.status("Done — " + drive.Path + " is ready.")
		return
	}
	c.status("Verifying by booting " + drive.Path + " in a VM...")
	if err := c.ports.BootCheck(drive.Path, c.log); err != nil {
		c.fail(err, verb+" succeeded, but the boot check failed: "+err.Error())
		return
	}
	c.status("Done — " + drive.Path + " is ready and confirmed bootable.")
}

// Verify checks a drive's integrity via `tacklebox verify`.
func (c *operationController) Verify(drive Drive) {
	defer c.done()
	err := c.ports.ExecArgs(drive.Path, func(device string) []string {
		return []string{"verify", device}
	}, c.log)
	if err != nil {
		c.fail(err, "Verify failed: "+err.Error())
		return
	}
	c.status(drive.Path + " passed verification.")
}

// Remove removes envID from the drive via `tacklebox remove --yes`.
func (c *operationController) Remove(envID string, drive Drive) {
	defer c.done()
	err := c.ports.ExecArgs(drive.Path, func(device string) []string {
		return []string{"remove", envID, device, "--yes"}
	}, c.log)
	if err != nil {
		c.fail(err, "Remove failed: "+err.Error())
		return
	}
	c.status("Removed " + envID + " from " + drive.Path + ".")
}

// FixPrerequisite runs the prerequisite repair, streaming log lines and
// reporting the outcome as a status.
func (c *operationController) FixPrerequisite(prereq *PrerequisiteError) {
	defer c.done()
	if err := prereq.Fix(c.log); err != nil {
		c.status(err.Error())
		return
	}
	c.status("Fixed — try again.")
}
