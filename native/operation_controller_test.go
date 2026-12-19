package main

import (
	"errors"
	"reflect"
	"testing"
)

type fakeOps struct {
	writeErr, execErr, argsErr, bootErr error
	cleaned                             []string
	args                                [][]string
}

func (f *fakeOps) ports() operationPorts {
	return operationPorts{
		WriteRecipe: func(curatedImage, bool) (string, error) {
			if f.writeErr != nil {
				return "", f.writeErr
			}
			return "/tmp/r.yaml", nil
		},
		CleanupRecipe: func(p string) { f.cleaned = append(f.cleaned, p) },
		ExecRecipe: func(sub, rec, drive string, on func(string)) error {
			on("exec " + sub)
			return f.execErr
		},
		ExecArgs: func(drive string, fn func(string) []string, on func(string)) error {
			f.args = append(f.args, fn("/dev/x"))
			on("args")
			return f.argsErr
		},
		BootCheck: func(drive string, on func(string)) error {
			on("boot")
			return f.bootErr
		},
		BootCheckSupport: func() bool { return true },
	}
}

func collect(f *fakeOps, run func(c *operationController)) []OperationEvent {
	var evs []OperationEvent
	run(&operationController{ports: f.ports(), emit: func(e OperationEvent) { evs = append(evs, e) }})
	return evs
}

func lastStatus(evs []OperationEvent) string {
	for i := len(evs) - 1; i >= 0; i-- {
		if evs[i].Kind == EventStatus {
			return evs[i].Text
		}
	}
	return ""
}

func TestOperationController(t *testing.T) {
	drive := Drive{Path: "/dev/sdx"}
	prereq := &PrerequisiteError{Message: "need qemu", FixLabel: "Install"}
	wrapped := errors.Join(errors.New("ctx"), prereq)
	boom := errors.New("boom")

	tests := []struct {
		name       string
		ops        fakeOps
		run        func(c *operationController)
		wantStatus string
		wantPrereq bool
		wantClean  int
	}{
		{"recipe write failure", fakeOps{writeErr: boom}, func(c *operationController) { c.Build(curatedImage{}, drive, false, true) }, "Failed to prepare recipe: boom", false, 0},
		{"tacklebox failure", fakeOps{execErr: boom}, func(c *operationController) { c.Add(curatedImage{}, drive, false, true) }, "Add failed: boom", false, 1},
		{"tacklebox prereq", fakeOps{execErr: wrapped}, func(c *operationController) { c.Update(curatedImage{}, drive, false, true) }, "", true, 1},
		{"success no boot", fakeOps{}, func(c *operationController) { c.Build(curatedImage{}, drive, false, true) }, "Done — /dev/sdx is ready.", false, 1},
		{"success boot", fakeOps{}, func(c *operationController) { c.Build(curatedImage{}, drive, true, true) }, "Done — /dev/sdx is ready and confirmed bootable.", false, 1},
		{"boot failure", fakeOps{bootErr: boom}, func(c *operationController) { c.Update(curatedImage{}, drive, true, true) }, "Update succeeded, but the boot check failed: boom", false, 1},
		{"boot prereq", fakeOps{bootErr: prereq}, func(c *operationController) { c.Build(curatedImage{}, drive, true, true) }, "Verifying by booting /dev/sdx in a VM...", true, 1},
		{"verify ok", fakeOps{}, func(c *operationController) { c.Verify(drive) }, "/dev/sdx passed verification.", false, 0},
		{"verify fail", fakeOps{argsErr: boom}, func(c *operationController) { c.Verify(drive) }, "Verify failed: boom", false, 0},
		{"verify prereq", fakeOps{argsErr: prereq}, func(c *operationController) { c.Verify(drive) }, "", true, 0},
		{"remove ok", fakeOps{}, func(c *operationController) { c.Remove("env1", drive) }, "Removed env1 from /dev/sdx.", false, 0},
		{"remove fail", fakeOps{argsErr: boom}, func(c *operationController) { c.Remove("env1", drive) }, "Remove failed: boom", false, 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := tt.ops
			evs := collect(&f, tt.run)
			if got := lastStatus(evs); got != tt.wantStatus {
				t.Errorf("status = %q, want %q", got, tt.wantStatus)
			}
			gotPrereq := false
			dones := 0
			for _, e := range evs {
				if e.Kind == EventPrerequisiteNeeded && e.Prereq == prereq {
					gotPrereq = true
				}
				if e.Kind == EventDone {
					dones++
				}
			}
			if gotPrereq != tt.wantPrereq {
				t.Errorf("prereq event = %v, want %v", gotPrereq, tt.wantPrereq)
			}
			if dones != 1 || evs[len(evs)-1].Kind != EventDone {
				t.Errorf("Done must be emitted exactly once, last: %v", evs)
			}
			if len(f.cleaned) != tt.wantClean {
				t.Errorf("cleanups = %d, want %d", len(f.cleaned), tt.wantClean)
			}
		})
	}
}

func TestOperationControllerArgs(t *testing.T) {
	f := &fakeOps{}
	collect(f, func(c *operationController) {
		c.Verify(Drive{Path: "/dev/a"})
		c.Remove("e", Drive{Path: "/dev/a"})
	})
	want := [][]string{{"verify", "/dev/x"}, {"remove", "e", "/dev/x", "--yes"}}
	if !reflect.DeepEqual(f.args, want) {
		t.Errorf("args = %v, want %v", f.args, want)
	}
}

func TestFixPrerequisite(t *testing.T) {
	for _, tt := range []struct {
		name string
		err  error
		want string
	}{{"ok", nil, "Fixed — try again."}, {"fail", errors.New("nope"), "nope"}} {
		t.Run(tt.name, func(t *testing.T) {
			p := &PrerequisiteError{Fix: func(on func(string)) error { on("fixing"); return tt.err }}
			evs := collect(&fakeOps{}, func(c *operationController) { c.FixPrerequisite(p) })
			if lastStatus(evs) != tt.want {
				t.Errorf("status = %q, want %q", lastStatus(evs), tt.want)
			}
			if evs[0].Kind != EventLogLine || evs[len(evs)-1].Kind != EventDone || len(evs) != 3 {
				t.Errorf("events = %v", evs)
			}
		})
	}
}
