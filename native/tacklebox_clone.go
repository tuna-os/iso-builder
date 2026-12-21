package main

const tackleboxRef = "abd698c1f643ae7890a9f4d8ce3cd6ea49fb7f71"

func tackleboxCloneScript(ref, repository string) string {
	return `set -e
git init tacklebox
cd tacklebox
git remote add origin ` + shellQuote(repository) + `
git fetch --depth 1 origin ` + shellQuote(ref) + `
git checkout FETCH_HEAD
`
}
