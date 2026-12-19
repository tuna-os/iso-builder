package main

import (
	"errors"
	"reflect"
	"testing"
)

func TestSelectionIsCurrentRejectsStaleDriveProbe(t *testing.T) {
	if selectionIsCurrent("/dev/sdb", "/dev/sdc", 4, 5) {
		t.Fatal("old path accepted")
	}
	if selectionIsCurrent("/dev/sdb", "/dev/sdb", 4, 5) {
		t.Fatal("old epoch accepted")
	}
}

func TestSelectionIsCurrentAcceptsCurrentDriveProbe(t *testing.T) {
	if !selectionIsCurrent("/dev/sdb", "/dev/sdb", 7, 7) {
		t.Fatal("current probe rejected")
	}
}

func TestSelectionIsCurrentRejectsEmptyPath(t *testing.T) {
	if selectionIsCurrent("", "", 1, 1) {
		t.Fatal("empty path accepted")
	}
}

func TestDriveSelectionStateRefreshAndBounds(t *testing.T) {
	s := &driveSelectionState{}
	drives := []Drive{
		{Path: "/dev/sdb", SizeH: "32.0 GiB"},
		{Path: "/dev/sdc", Model: "Samsung Flash", SizeH: "64.0 GiB"},
	}

	labels, err := s.refresh(func() ([]Drive, error) {
		return drives, nil
	})
	if err != nil {
		t.Fatalf("unexpected refresh error: %v", err)
	}
	wantLabels := []string{
		"/dev/sdb  —  32.0 GiB",
		"/dev/sdc  —  Samsung Flash  (64.0 GiB)",
	}
	if !reflect.DeepEqual(labels, wantLabels) {
		t.Fatalf("labels = %q, want %q", labels, wantLabels)
	}

	if _, ok := s.driveAt(-1); ok {
		t.Fatal("negative index accepted")
	}
	if _, ok := s.driveAt(len(drives)); ok {
		t.Fatal("out-of-range index accepted")
	}
	got, ok := s.driveAt(1)
	if !ok || got.Path != "/dev/sdc" {
		t.Fatalf("driveAt(1) = (%+v, %v), want /dev/sdc", got, ok)
	}

	// Mark drive managed, then confirm a failing refresh clears managed status
	// and preserves the previously discovered drives.
	probe, ok := s.beginProbe(0)
	if !ok {
		t.Fatal("beginProbe(0) failed")
	}
	if !s.applyProbe(probe, 0, true) || !s.isManaged() {
		t.Fatal("expected managed state after current probe")
	}

	wantErr := errors.New("lsblk failed")
	if _, err := s.refresh(func() ([]Drive, error) {
		return nil, wantErr
	}); !errors.Is(err, wantErr) {
		t.Fatalf("refresh error = %v, want %v", err, wantErr)
	}
	if s.isManaged() {
		t.Fatal("expected failing refresh to clear managed state")
	}
	if got, ok := s.driveAt(0); !ok || got.Path != "/dev/sdb" {
		t.Fatalf("expected prior drives preserved on error, got (%+v, %v)", got, ok)
	}
}

func TestDriveSelectionStateCurrentProbe(t *testing.T) {
	for _, tc := range []struct {
		name      string
		isManaged bool
		output    string
	}{
		{name: "managed", isManaged: true, output: "tunaos-gnome"},
		{name: "unmanaged", isManaged: false, output: "not a tacklebox drive"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := &driveSelectionState{}
			if _, err := s.refresh(func() ([]Drive, error) {
				return []Drive{{Path: "/dev/sdb", SizeH: "32.0 GiB"}}, nil
			}); err != nil {
				t.Fatal(err)
			}

			ui := make(chan func(), 1)
			var started Drive
			var results []driveProbeResult

			ok := s.startProbe(
				0,
				func(d Drive) { started = d },
				func(path string) (bool, string) {
					if path != "/dev/sdb" {
						t.Errorf("probed path = %q, want /dev/sdb", path)
					}
					return tc.isManaged, tc.output
				},
				func(fn func()) { ui <- fn },
				func() int { return 0 },
				func(res driveProbeResult) { results = append(results, res) },
			)
			if !ok {
				t.Fatal("expected probe to start")
			}
			if started.Path != "/dev/sdb" {
				t.Fatalf("started.Path = %q, want /dev/sdb", started.Path)
			}

			(<-ui)()

			if len(results) != 1 {
				t.Fatalf("got %d results, want 1", len(results))
			}
			if results[0].isManaged != tc.isManaged || results[0].output != tc.output {
				t.Fatalf("unexpected probe result: %+v", results[0])
			}
			if s.isManaged() != tc.isManaged {
				t.Fatalf("isManaged() = %v, want %v", s.isManaged(), tc.isManaged)
			}
		})
	}
}

func TestDriveSelectionStateStaleProbeIgnored(t *testing.T) {
	s := &driveSelectionState{}
	if _, err := s.refresh(func() ([]Drive, error) {
		return []Drive{
			{Path: "/dev/sdb", SizeH: "32.0 GiB"},
			{Path: "/dev/sdc", SizeH: "64.0 GiB"},
		}, nil
	}); err != nil {
		t.Fatal(err)
	}

	selectedIdx := 0
	firstStarted := make(chan struct{})
	releaseFirst := make(chan struct{})
	ui := make(chan func(), 2)
	var firstResults, secondResults []driveProbeResult

	if !s.startProbe(
		0,
		nil,
		func(string) (bool, string) {
			close(firstStarted)
			<-releaseFirst
			return true, "stale-managed"
		},
		func(fn func()) { ui <- fn },
		func() int { return selectedIdx },
		func(res driveProbeResult) { firstResults = append(firstResults, res) },
	) {
		t.Fatal("expected first probe to start")
	}
	<-firstStarted

	// User switches selection to /dev/sdc before the first probe finishes.
	selectedIdx = 1
	if !s.startProbe(
		1,
		nil,
		func(string) (bool, string) { return false, "blank" },
		func(fn func()) { ui <- fn },
		func() int { return selectedIdx },
		func(res driveProbeResult) { secondResults = append(secondResults, res) },
	) {
		t.Fatal("expected second probe to start")
	}

	// Second probe completes while selection is index 1, then stale first probe finishes.
	(<-ui)()
	close(releaseFirst)
	(<-ui)()

	if len(firstResults) != 0 {
		t.Fatalf("expected stale probe to be ignored, got %+v", firstResults)
	}
	if len(secondResults) != 1 || secondResults[0].drive.Path != "/dev/sdc" {
		t.Fatalf("unexpected second probe results: %+v", secondResults)
	}
	if s.isManaged() {
		t.Fatal("stale probe mutated managed state")
	}

	// Clearing selection (-1) also rejects an in-flight probe even with matching epoch.
	probe, ok := s.beginProbe(1)
	if !ok {
		t.Fatal("beginProbe(1) failed")
	}
	if s.applyProbe(probe, -1, true) {
		t.Fatal("expected probe with unselected drive (-1) to be rejected")
	}
}

func TestDriveSelectionStateRefreshInvalidatesProbe(t *testing.T) {
	s := &driveSelectionState{}
	sameDrive := []Drive{{Path: "/dev/sdb", SizeH: "32.0 GiB"}}
	if _, err := s.refresh(func() ([]Drive, error) {
		return sameDrive, nil
	}); err != nil {
		t.Fatal(err)
	}

	probeStarted := make(chan struct{})
	releaseProbe := make(chan struct{})
	ui := make(chan func(), 1)
	var results []driveProbeResult

	if !s.startProbe(
		0,
		nil,
		func(string) (bool, string) {
			close(probeStarted)
			<-releaseProbe
			return true, "old-env"
		},
		func(fn func()) { ui <- fn },
		func() int { return 0 },
		func(res driveProbeResult) { results = append(results, res) },
	) {
		t.Fatal("expected probe to start")
	}
	<-probeStarted

	// Refresh returns the exact same drive at index 0, so only the incremented
	// epoch distinguishes the stale pre-refresh probe.
	if _, err := s.refresh(func() ([]Drive, error) {
		return sameDrive, nil
	}); err != nil {
		t.Fatal(err)
	}

	close(releaseProbe)
	(<-ui)()

	if len(results) != 0 {
		t.Fatalf("expected refresh-invalidated probe to be ignored, got %+v", results)
	}
	if s.isManaged() {
		t.Fatal("refresh-invalidated probe mutated managed state")
	}
}
