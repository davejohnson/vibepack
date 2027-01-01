package app

import (
	"path/filepath"
	"strings"
)

// Version is the released version of vibepack.
const Version = "0.3.0"

type sitePack struct {
	Name        string      `json:"name"`
	Ref         string      `json:"ref"`
	Version     string      `json:"version"`
	Description string      `json:"description"`
	Starter     bool        `json:"starter"`
	Contents    [][2]string `json:"contents"`
}

type siteData struct {
	Version string     `json:"version"`
	Packs   []sitePack `json:"packs"`
	Listed  []sitePack `json:"listed"`
}

func siteContents(pack LoadedPack) [][2]string {
	out := [][2]string{}
	for _, line := range describePackContents(pack) {
		out = append(out, [2]string{line.Label, line.Detail})
	}
	return out
}

// runSiteData describes the built-in packs and the packs listed in directoryFile for the
// website build, so the page cannot drift from what `vibepack init` really installs.
func runSiteData(directoryFile, cacheDir string) (string, error) {
	data := siteData{Version: Version, Packs: []sitePack{}, Listed: []sitePack{}}
	for _, manifest := range listBuiltinPacks() {
		loaded, err := loadBuiltinPack(manifest.Name)
		if err != nil {
			return "", err
		}
		ref := "builtin:" + manifest.Name
		data.Packs = append(data.Packs, sitePack{
			Name: manifest.Name, Ref: ref, Version: manifest.Version, Description: manifest.Description,
			Starter: contains(DefaultBuiltinPacks, ref), Contents: siteContents(loaded),
		})
	}

	var listed []struct {
		Ref string `json:"ref"`
	}
	if _, err := readJSONFile(directoryFile, &listed); err != nil {
		return "", err
	}
	for _, entry := range listed {
		loaded, err := loadPack(entry.Ref, LoadPackOptions{HomeDir: cacheDir, PacksCacheDir: filepath.Join(cacheDir, "packs"), Refresh: true})
		if err != nil {
			return "", err
		}
		description := ""
		if loaded.RootDir != "" && fileExists(filepath.Join(loaded.RootDir, "vibepack.json")) {
			description = loaded.Manifest.Description
		}
		data.Listed = append(data.Listed, sitePack{
			Name: strings.TrimPrefix(entry.Ref, "gh:"), Ref: entry.Ref, Version: loaded.Manifest.Version,
			Description: description, Contents: siteContents(loaded),
		})
	}
	return StringifyJSON(data), nil
}
