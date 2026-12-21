package main

import (
	"net/url"
	"strings"
	"testing"
	"unicode"
)

func TestFilterCatalogByMetadata(t *testing.T) {
	images := []curatedImage{
		{Name: "Fedora GNOME", Base: "fedora", Desktop: "gnome", Architectures: []string{"amd64"}},
		{Name: "Debian KDE", Base: "debian", Desktop: "kde", Architectures: []string{"arm64"}},
	}
	got, err := filterCatalog(images, "base:fedora de:gnome arch:x86_64")
	if err != nil || len(got) != 1 || got[0].Name != "Fedora GNOME" {
		t.Fatalf("filtered catalog = %#v, err = %v", got, err)
	}
}

func TestFilterCatalogCustomURI(t *testing.T) {
	got, err := filterCatalog(nil, "oci://ghcr.io/tuna-os/bonito:gnome")
	if err != nil || len(got) != 1 || got[0].Image != "ghcr.io/tuna-os/bonito:gnome" {
		t.Fatalf("custom image = %#v, err = %v", got, err)
	}
}

func TestFilterCatalogRejectsInvalidCustomURI(t *testing.T) {
	if _, err := filterCatalog(nil, "oci://not-an-image"); err == nil {
		t.Fatal("expected malformed custom image URI to be rejected")
	}
}

func FuzzFilterCatalog(f *testing.F) {
	for _, seed := range []string{
		"",
		"fedora",
		"base:fedora de:gnome arch:x86_64",
		"oci://ghcr.io/tuna-os/bonito:gnome",
		"docker://registry.example.com/team/image:latest",
		"ghcr://tuna-os/bonito:v1",
		"oci:///team/image:latest",
		"oci://ghcr.io/team/image",
		"oci://ghcr.io/team/image:",
		"oci://ghcr.io/team/image@",
		"oci://ghcr.io/team/image@sha256:deadbeef",
		`oci://ghcr.io/team/"image":latest`,
		"oci://ghcr.io/team/im age:latest",
	} {
		f.Add(seed)
	}

	images := []curatedImage{
		{Name: "Fedora GNOME", Image: "ghcr.io/tuna-os/fedora:latest", Base: "fedora", Desktop: "gnome", Architectures: []string{"amd64"}},
		{Name: "Debian KDE", Image: "ghcr.io/tuna-os/debian:latest", Base: "debian", Desktop: "kde", Architectures: []string{"arm64"}},
	}

	f.Fuzz(func(t *testing.T, query string) {
		_, _ = filterCatalog(images, query)

		image, recognized, err := parseCustomImageURI(query)
		if !recognized || err != nil {
			return
		}
		if strings.IndexFunc(query, unicode.IsSpace) >= 0 || strings.ContainsAny(query, `\"'`) {
			t.Fatalf("accepted custom URI containing whitespace or quotes: %q", query)
		}

		ref, err := url.Parse("oci://" + image.Image)
		if err != nil || ref.Host == "" || !strings.Contains(ref.Path, "/") {
			t.Fatalf("accepted custom URI without registry and repository: %q (parsed as %q, err %v)", query, image.Image, err)
		}
		reference := ref.Path[strings.LastIndex(ref.Path, "/")+1:]
		tag := false
		if colon := strings.LastIndex(reference, ":"); colon > strings.LastIndex(reference, "@") {
			tag = colon < len(reference)-1
		}
		digest := false
		if at := strings.LastIndex(reference, "@"); at >= 0 {
			digestValue := reference[at+1:]
			if colon := strings.IndexByte(digestValue, ':'); colon > 0 && colon < len(digestValue)-1 {
				digest = true
			}
		}
		if !tag && !digest {
			t.Fatalf("accepted custom URI without a non-empty tag or digest: %q (parsed as %q)", query, image.Image)
		}
	})
}
