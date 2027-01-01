package app

import "time"

func createDefaultConfig(packs []string) UserConfig {
	if len(packs) == 0 {
		packs = append([]string(nil), DefaultBuiltinPacks...)
	}
	return UserConfig{SchemaVersion: 1, Mode: "auto", Packs: packs, Mcps: []McpSpec{}}
}

func createEmptyLockfile() Lockfile {
	lock := Lockfile{SchemaVersion: 1}
	lock.Packs.m = map[string]LockedPack{}
	lock.Mcps.m = map[string]LockedMcp{}
	return lock
}

func createEmptyState() ManagedState {
	state := ManagedState{
		SchemaVersion:  1,
		LastSyncedAt:   jsISO(time.Unix(0, 0)),
		SharedSkills:   []string{},
		SharedGuidance: []string{},
	}
	state.Harnesses.m = map[string]HarnessManagedState{}
	return state
}

// loadUserConfig returns nil when there is no config file yet.
func loadUserConfig(paths Paths) (*UserConfig, error) {
	var config UserConfig
	found, err := readJSONFile(paths.ConfigFile, &config)
	if err != nil || !found {
		return nil, err
	}
	return &config, nil
}

func saveUserConfig(paths Paths, config *UserConfig) error {
	return writeJSONAtomic(paths.ConfigFile, config, 0o644)
}

func loadLockfile(paths Paths) (Lockfile, error) {
	lock := createEmptyLockfile()
	_, err := readJSONFile(paths.LockFile, &lock)
	return lock, err
}

func saveLockfile(paths Paths, lock Lockfile) error {
	return writeJSONAtomic(paths.LockFile, lock, 0o644)
}

func loadState(paths Paths) (ManagedState, error) {
	state := createEmptyState()
	_, err := readJSONFile(paths.StateFile, &state)
	return state, err
}

func saveState(paths Paths, state ManagedState) error {
	return writeJSONAtomic(paths.StateFile, state, 0o644)
}
