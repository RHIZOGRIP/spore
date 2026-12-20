# @rhizogrip/spore-plugin-files

Finding and reading files for spores: [ripgrep](https://github.com/BurntSushi/ripgrep) (`rg`),
[fd](https://github.com/sharkdp/fd) (`fdfind`), [jq](https://jqlang.org),
[tree](https://oldmanprogrammer.net/source.php?dir=projects/tree) and `file`, as the machine has
them, with a reference that shows the agent how to search contents and names, take one field out
of a JSON file, see a directory in one call and tell what a file is. With them,
[smol-toml](https://github.com/squirrelchat/smol-toml) and
[jsonc-parser](https://github.com/microsoft/node-jsonc-parser), importable by the programs an agent
writes, for TOML and for JSON with comments.

A plugin for [spore](https://rhizogrip.com); all of them:
[rhizogrip.com/plugins](https://rhizogrip.com/plugins).

```
npm i -g @rhizogrip/spore-plugin-files
spore plugin allow files
```

The machine must have `rg`, `fdfind`, `jq`, `tree` and `file`, which npm does not install:
`apt install ripgrep fd-find jq tree file` on Debian or Ubuntu, `dnf install ripgrep fd-find jq
tree file` on Fedora. Without them the plugin is refused, when it is allowed and at each turn,
naming what is missing. It needs spore 1.79 or later.

The plugin needs fd under the name `fdfind`, which is what Debian and Ubuntu install. Where it is
installed as `fd`, Fedora among them:

```
sudo ln -s "$(command -v fd)" /usr/local/bin/fdfind
```

A spore uses it once its `spore.cmk` says `plugins: [files]`. Its workspace then has
`plugins/files.md`, the reference, and the two libraries under `node_modules/`, which its programs
import by name. A cell is not given the libraries.

## License

Apache-2.0
