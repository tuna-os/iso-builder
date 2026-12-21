package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestTackleboxCloneScriptFetchesPinnedCommit(t *testing.T) {
	origin := filepath.Join(t.TempDir(), "origin")
	runGit := func(args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		output, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, output)
		}
		return strings.TrimSpace(string(output))
	}

	if err := os.Mkdir(origin, 0o755); err != nil {
		t.Fatal(err)
	}
	runGit("init", origin)
	runGit("-C", origin, "config", "user.name", "Test")
	runGit("-C", origin, "config", "user.email", "test@example.com")
	if err := os.WriteFile(filepath.Join(origin, "README"), []byte("fixture\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit("-C", origin, "add", "README")
	runGit("-C", origin, "commit", "-m", "fixture")
	pinnedCommit := runGit("-C", origin, "rev-parse", "HEAD")

	workDir := t.TempDir()
	script := tackleboxCloneScript(pinnedCommit, origin)
	cmd := exec.Command("sh", "-c", script)
	cmd.Dir = workDir
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("clone script failed: %v\n%s", err, output)
	}

	clonedDir := filepath.Join(workDir, "tacklebox")
	if got := runGit("-C", clonedDir, "rev-parse", "HEAD"); got != pinnedCommit {
		t.Fatalf("cloned HEAD = %s, want pinned commit %s", got, pinnedCommit)
	}
	if got := runGit("-C", clonedDir, "rev-parse", "--is-shallow-repository"); got != "true" {
		t.Fatalf("clone is shallow = %s, want true", got)
	}
}
