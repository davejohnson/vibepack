package app

import (
	"fmt"
	"io"
	"os"
	"strings"
)

type flagSpec struct {
	strings []string
	multi   []string
	bools   []string
	// positionals says whether bare arguments are accepted
	positionals bool
}

type parsedArgs struct {
	values      map[string]string
	lists       map[string][]string
	flags       map[string]bool
	positionals []string
}

func (p parsedArgs) profile() ProfileRequest {
	name, ok := p.values["profile"]
	return ProfileRequest{Set: ok, Name: name}
}

func (p parsedArgs) manage() ManageOptions {
	return ManageOptions{DryRun: p.flags["dry-run"], NoSync: p.flags["no-sync"], Offline: p.flags["offline"], Profile: p.values["profile"]}
}

// parseArgs reads `--name value`, `--name=value` and bare flags. Anything it was not told about is an error.
func parseArgs(args []string, spec flagSpec) (parsedArgs, error) {
	parsed := parsedArgs{values: map[string]string{}, lists: map[string][]string{}, flags: map[string]bool{}}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			parsed.positionals = append(parsed.positionals, args[i+1:]...)
			break
		}
		if !strings.HasPrefix(arg, "--") {
			if !spec.positionals {
				return parsed, fmt.Errorf("Unexpected argument '%s'. This command does not take positional arguments", arg)
			}
			parsed.positionals = append(parsed.positionals, arg)
			continue
		}
		name, value, hasValue := strings.Cut(arg[2:], "=")
		switch {
		case contains(spec.bools, name):
			if hasValue {
				return parsed, fmt.Errorf("Option '--%s' does not take an argument", name)
			}
			parsed.flags[name] = true
		case contains(spec.strings, name) || contains(spec.multi, name):
			if !hasValue {
				if i+1 >= len(args) {
					return parsed, fmt.Errorf("Option '--%s <value>' argument missing", name)
				}
				i++
				value = args[i]
			}
			if contains(spec.multi, name) {
				parsed.lists[name] = append(parsed.lists[name], value)
			} else {
				parsed.values[name] = value
			}
		default:
			return parsed, fmt.Errorf("Unknown option '--%s'", name)
		}
	}
	return parsed, nil
}

var runFlags = []string{"dry-run", "no-sync", "offline"}

// Main runs the command line and returns the process exit code.
func Main(args []string, stdout, stderr io.Writer) int {
	code, err := run(args, stdout)
	if err != nil {
		fmt.Fprintf(stderr, "Error: %s\n", err.Error())
		return 1
	}
	return code
}

func run(argv []string, stdout io.Writer) (int, error) {
	if len(argv) == 0 || argv[0] == "-h" || argv[0] == "--help" || argv[0] == "help" {
		help, _ := starterTemplates.ReadFile("templates/help.txt")
		fmt.Fprintln(stdout, string(help))
		return 0, nil
	}
	if argv[0] == "--version" || argv[0] == "version" {
		fmt.Fprintln(stdout, Version)
		return 0, nil
	}
	paths := ResolvePaths("")
	cmd, rest := argv[0], argv[1:]
	print := func(out string, err error) (int, error) {
		if err != nil {
			return 1, err
		}
		fmt.Fprintln(stdout, out)
		return 0, nil
	}
	needName := func(parsed parsedArgs, usage string) (string, error) {
		if len(parsed.positionals) == 0 || parsed.positionals[0] == "" {
			return "", fmt.Errorf("%s", usage)
		}
		return parsed.positionals[0], nil
	}

	switch cmd {
	case "init":
		parsed, err := parseArgs(rest, flagSpec{strings: []string{"remote", "profile"}, multi: []string{"pack"}, bools: append([]string{"force"}, runFlags...), positionals: true})
		if err != nil {
			return 1, err
		}
		return print(runInit(paths, InitOptions{
			Packs: parsed.lists["pack"], RemoteRepo: parsed.values["remote"], Profile: parsed.values["profile"],
			Force: parsed.flags["force"], NoSync: parsed.flags["no-sync"], DryRun: parsed.flags["dry-run"], Offline: parsed.flags["offline"],
		}))

	case "add", "remove", "rm":
		parsed, err := parseArgs(rest, flagSpec{strings: []string{"profile"}, bools: runFlags, positionals: true})
		if err != nil {
			return 1, err
		}
		if cmd == "add" {
			target, err := needName(parsed, "Usage: vibepack add <pack> [--profile <name>]")
			if err != nil {
				return 1, err
			}
			return print(runAddPack(paths, target, parsed.manage()))
		}
		target, err := needName(parsed, "Usage: vibepack remove <pack> [--profile <name>]")
		if err != nil {
			return 1, err
		}
		return print(runRemovePack(paths, target, parsed.manage()))

	case "profile", "profiles":
		sub := "list"
		var subRest []string
		if len(rest) > 0 {
			sub, subRest = rest[0], rest[1:]
		}
		switch sub {
		case "list", "ls":
			return print(runProfileList(paths))
		case "create", "add":
			parsed, err := parseArgs(subRest, flagSpec{strings: []string{"description"}, bools: append([]string{"use"}, runFlags...), positionals: true})
			if err != nil {
				return 1, err
			}
			name, err := needName(parsed, "Usage: vibepack profile create <name> [--description <text>] [--use]")
			if err != nil {
				return 1, err
			}
			return print(runProfileCreate(paths, name, ProfileCreateOptions{ManageOptions: parsed.manage(), Description: parsed.values["description"], Use: parsed.flags["use"]}))
		case "use", "switch":
			parsed, err := parseArgs(subRest, flagSpec{bools: append([]string{"none"}, runFlags...), positionals: true})
			if err != nil {
				return 1, err
			}
			name := ""
			if !parsed.flags["none"] {
				if len(parsed.positionals) == 0 {
					return 1, fmt.Errorf("Usage: vibepack profile use <name|default> | --none")
				}
				name = parsed.positionals[0]
			}
			return print(runProfileUse(paths, name, parsed.manage()))
		case "remove", "rm", "delete":
			parsed, err := parseArgs(subRest, flagSpec{bools: runFlags, positionals: true})
			if err != nil {
				return 1, err
			}
			name, err := needName(parsed, "Usage: vibepack profile remove <name>")
			if err != nil {
				return 1, err
			}
			return print(runProfileRemove(paths, name, parsed.manage()))
		}
		return 1, fmt.Errorf("Usage: vibepack profile <list|create|use|remove> ...")

	case "mcp":
		sub := ""
		var subRest []string
		if len(rest) > 0 {
			sub, subRest = rest[0], rest[1:]
		}
		switch sub {
		case "add":
			parsed, err := parseArgs(subRest, flagSpec{
				strings: []string{"npm", "pypi", "url", "cmd", "version", "profile"},
				multi:   []string{"arg", "env-var", "harness"},
				bools:   append([]string{"all"}, runFlags...), positionals: true,
			})
			if err != nil {
				return 1, err
			}
			name, err := needName(parsed, "Usage: vibepack mcp add <name> --npm <pkg> | --pypi <pkg> | --url <url> | --cmd <cmd>")
			if err != nil {
				return 1, err
			}
			spec := McpSpec{Name: name, EnvVars: parsed.lists["env-var"], Harnesses: parsed.lists["harness"]}
			if parsed.flags["all"] {
				spec.ForceAll = boolPtr(true)
			}
			version := firstNonEmpty(parsed.values["version"], "latest")
			switch {
			case parsed.values["npm"] != "":
				spec.Transport, spec.Package, spec.Version, spec.Args = "npm", parsed.values["npm"], version, parsed.lists["arg"]
			case parsed.values["pypi"] != "":
				spec.Transport, spec.Package, spec.Version, spec.Args = "pypi", parsed.values["pypi"], version, parsed.lists["arg"]
			case parsed.values["url"] != "":
				spec.Transport, spec.URL = "http", parsed.values["url"]
			case parsed.values["cmd"] != "":
				spec.Transport, spec.Command, spec.Args = "command", parsed.values["cmd"], parsed.lists["arg"]
			default:
				return 1, fmt.Errorf("Specify one of --npm, --pypi, --url, or --cmd.")
			}
			return print(runAddMcp(paths, spec, parsed.manage()))
		case "remove", "rm":
			parsed, err := parseArgs(subRest, flagSpec{strings: []string{"profile"}, bools: runFlags, positionals: true})
			if err != nil {
				return 1, err
			}
			name, err := needName(parsed, "Usage: vibepack mcp remove <name> [--profile <name>]")
			if err != nil {
				return 1, err
			}
			return print(runRemoveMcp(paths, name, parsed.manage()))
		}
		return 1, fmt.Errorf("Usage: vibepack mcp <add|remove> ...")

	case "sync", "update":
		spec := flagSpec{strings: []string{"profile"}, bools: []string{"dry-run"}}
		if cmd == "sync" {
			spec.bools = append(spec.bools, "offline")
		}
		parsed, err := parseArgs(rest, spec)
		if err != nil {
			return 1, err
		}
		report, err := runSync(paths, SyncOptions{Profile: parsed.profile(), DryRun: parsed.flags["dry-run"], Offline: parsed.flags["offline"], Refresh: cmd == "update"})
		if err != nil {
			return 1, err
		}
		return print(formatSyncReport(report), nil)

	case "new":
		parsed, err := parseArgs(rest, flagSpec{strings: []string{"from"}, positionals: true})
		if err != nil {
			return 1, err
		}
		name, err := needName(parsed, "Give the pack a name, for example: vibepack new my-pack")
		if err != nil {
			return 1, err
		}
		var from *LoadedPack
		if ref := parsed.values["from"]; ref != "" {
			loaded, err := loadPack(ref, LoadPackOptions{HomeDir: paths.HomeDir, PacksCacheDir: paths.PacksCacheDir, Refresh: true})
			if err != nil {
				return 1, err
			}
			from = &loaded
		}
		result, err := runNew(name, "", from)
		if err != nil {
			return 1, err
		}
		return print(formatNewReport(result), nil)

	case "publish":
		parsed, err := parseArgs(rest, flagSpec{positionals: true})
		if err != nil {
			return 1, err
		}
		dir, _ := os.Getwd()
		if len(parsed.positionals) > 0 {
			dir = parsed.positionals[0]
		}
		report, err := runPublish(dir, nil)
		if err != nil {
			return 1, err
		}
		fmt.Fprintln(stdout, formatPublishReport(report))
		if len(report.Problems) > 0 {
			return 1, nil
		}
		return 0, nil

	case "doctor":
		parsed, err := parseArgs(rest, flagSpec{strings: []string{"profile"}})
		if err != nil {
			return 1, err
		}
		report, err := runDoctor(paths, DoctorOptions{Profile: parsed.profile()})
		if err != nil {
			return 1, err
		}
		fmt.Fprintln(stdout, formatDoctorReport(report))
		if report.Failed > 0 {
			return 1, nil
		}
		return 0, nil

	case "list", "ls":
		parsed, err := parseArgs(rest, flagSpec{strings: []string{"profile"}})
		if err != nil {
			return 1, err
		}
		return print(runList(paths, parsed.profile()))

	case "site-data":
		// Used by the website build (site/build.mjs); not listed in the help.
		if len(rest) != 2 {
			return 1, fmt.Errorf("Usage: vibepack site-data <directory.json> <cache folder>")
		}
		return print(runSiteData(rest[0], rest[1]))

	case "push":
		repo := ""
		if len(rest) > 0 {
			repo = rest[0]
		}
		return print(runPush(paths, repo, ""))

	case "pull":
		parsed, err := parseArgs(rest, flagSpec{strings: []string{"profile"}, bools: []string{"dry-run", "no-sync"}, positionals: true})
		if err != nil {
			return 1, err
		}
		repo := ""
		if len(parsed.positionals) > 0 {
			repo = parsed.positionals[0]
		}
		return print(runPull(paths, repo, PullOptions{Profile: parsed.profile(), DryRun: parsed.flags["dry-run"], NoSync: parsed.flags["no-sync"]}))
	}
	return 1, fmt.Errorf("Unknown command \"%s\". Run `vibepack --help` for usage.", cmd)
}
