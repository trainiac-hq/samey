# The parser ours is checked against

`glance.js` is [glance](https://github.com/lpil/glance), a Gleam parser written
in Gleam, compiled to JavaScript. Only the tests use it: our own parser is
several times as fast, and it has to read Gleam just as glance does.
`bun scripts/agree.ts <folder>` checks that on all of the Gleam in a folder.

`bun test/glance/build.ts` makes `glance.js` again, which needs Gleam. We
haven't changed any of it. `entry.js` adds a `tag` to each value, which is the
name of its constructor, and `glance.d.ts` is ours and says what the values are.

| What's in it                                           | Version | Licence                                 |
| ------------------------------------------------------ | ------- | --------------------------------------- |
| [glance](https://hex.pm/packages/glance)               | 7.0.0   | [Apache-2.0](licences/glance.txt)       |
| [glexer](https://hex.pm/packages/glexer)               | 2.5.0   | [MIT](licences/glexer.txt)              |
| [gleam_stdlib](https://hex.pm/packages/gleam_stdlib)   | 1.2.0   | [Apache-2.0](licences/gleam_stdlib.txt) |
| [splitter](https://hex.pm/packages/splitter)           | 1.3.0   | [Apache-2.0](licences/splitter.txt)     |
| [Gleam's prelude](https://github.com/gleam-lang/gleam) | 1.19.2  | [Apache-2.0](licences/gleam_stdlib.txt) |
