# Working in this repository

## Branch rule

`main` is the release line only. Work that fixes a problem found while using the
plugin lands on the long-lived **`bugfix`** branch, never straight on `main`.

- Start `bugfix` from `main` once; every later fix for a reported problem is
  committed on the same branch, so the outstanding fixes stay in one place.
- Do **not** change `package.json` `version`, create tags, or publish a GitHub
  release from `bugfix`. Those belong to the release step on `main`.
- One fix is **not** a release. A batch of fixes accumulates on `bugfix` and
  ships as a single version bump after the merge — never bump the version per
  fix, and never announce a release mid-batch.
- The maintainer decides when `bugfix` is merged into `main`. Only after that
  merge does a release happen: bump the version on `main`, push the tag, and let
  the release workflow build the package.
- Installing a local build from `bugfix` into the DSH profile is fine for
  testing; it keeps the released version number, so the running copy and the
  repository do not drift into a second numbering scheme.

## Flow

1. A problem is reported (a message here, or an issue).
2. Fix it on `bugfix`, with the usual `node --check` plus a throwaway harness
   outside the repository.
3. Commit with a conventional message; push `bugfix` to origin.
4. The maintainer merges `bugfix` into `main`.
5. Release on `main`: bump `version`, tag, and push — the release workflow
   attaches the package to that tag.

## Commits

- Conventional commits (`feat(panel):`, `fix(comments):`, …); the body explains
  the user-visible change, not the diff.
- Update `README.md` and `README.zh.md` together when behaviour changes.
- Keep the panel's zh/en dictionaries in sync: every `t('key')` needs a string
  in both `lib/client.js` language blocks.
