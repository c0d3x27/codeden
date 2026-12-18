/**
 * Fixed scripts for the private exec channel. All values travel as argv or binary
 * stdin. Rehearse the exact import in a new repository without access to origin
 * or the source object store. Never check out remote code on the server.
 */
const common = String.raw`
set -euo pipefail
umask 077
export LC_ALL=C GIT_NO_REPLACE_OBJECTS=1 GIT_TERMINAL_PROMPT=0 GIT_ALLOW_PROTOCOL=file
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export GIT_AUTHOR_NAME=CodeDen GIT_AUTHOR_EMAIL=backup@codeden.invalid
export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
export GIT_AUTHOR_DATE=2000-01-01T00:00:00Z GIT_COMMITTER_DATE=2000-01-01T00:00:00Z

fingerprint() (
  cd "$1"
  test "$(pwd -P)" = "$1" && test -d .git && test ! -L .git && test -f .git/codeden-clone-ready || exit 41
  test "$(git symbolic-ref HEAD)" = "refs/heads/$2" || exit 41
  test "$(git rev-parse --is-shallow-repository)" = false || exit 42
  for p in objects/info/alternates info/grafts MERGE_HEAD CHERRY_PICK_HEAD REVERT_HEAD rebase-merge rebase-apply sequencer BISECT_START index.lock worktrees modules; do
    if test -e ".git/$p"; then exit 42; fi
  done
  git for-each-ref --format='%(objectname) %(refname)' > "$tmp/refs"
  if grep -Ev '^[0-9a-f]+ refs/(heads|tags|remotes/origin|codeden/checkpoints)/' "$tmp/refs" >/dev/null; then exit 42; fi
  git ls-files --others --ignored --exclude-standard -z > "$tmp/ignored"
  if test -s "$tmp/ignored"; then exit 43; fi
  if find . -name .git -prune -o ! -type d ! -type f ! -type l -print -quit | grep -q .; then exit 42; fi
  git ls-files -v > "$tmp/files"
  if grep -v '^H ' "$tmp/files" >/dev/null; then exit 42; fi
  head=$(git rev-parse HEAD)
  index=$(git write-tree)
  cp .git/index "$tmp/index"
  export GIT_INDEX_FILE="$tmp/index"
  git add -A -- .
  tree=$(git write-tree)
  git ls-tree -r "$index" > "$tmp/files-index" || exit 42
  if grep '^160000 ' "$tmp/files-index" >/dev/null; then exit 42; fi
  git ls-tree -r "$tree" > "$tmp/files"
  if grep '^160000 ' "$tmp/files" >/dev/null; then exit 42; fi
  refs=$(sha256sum "$tmp/refs" | cut -d' ' -f1)
  printf '%s %s %s %s\n' "$head" "$index" "$tree" "$refs"
)

# Detect normalisation and filters that would silently alter file contents.
contents() (
  cd "$1"
  find . -path ./.git -prune -o -type f -print0 | sort -z | xargs -0 -r sha256sum -z | sha256sum
)

unpack() (
  dir=$1
  branch=$2
  test ! -e "$dir" && test ! -L "$dir" || exit 44
  mkdir -p "$(dirname "$dir")"
  mkdir "$dir"
  git -c transfer.fsckObjects=true clone -q --mirror -- "$tmp/recovery.bundle" "$dir/.git"
  cd "$dir"
  git --git-dir=.git config core.bare false
  git config --remove-section remote.origin
  git config core.logAllRefUpdates true
  git fsck --full --no-reflogs --no-progress >/dev/null
  git symbolic-ref HEAD "refs/heads/$branch"
  git read-tree --reset -u 'refs/codeden/working^{tree}'
  git read-tree 'refs/codeden/staged^{tree}'
  git update-ref -d refs/codeden/working
  git update-ref -d refs/codeden/staged
  printf '%s\n' "$branch" > .git/codeden-clone-ready
  test "$(fingerprint "$dir" "$branch")" = "$3" || exit 45
)
`;

export const exportGit =
  common +
  String.raw`
if test "$4" = clean; then
  git -C "$1" status --porcelain --untracked-files=all > "$tmp/changes"
  if test -s "$tmp/changes"; then exit 48; fi
fi
before=$(fingerprint "$1" "$2")
read -r head index tree refs <<< "$before"
if test "$4" = clean; then
  test "$index" = "$tree" && test "$index" = "$(git -C "$1" rev-parse 'HEAD^{tree}')" || exit 48
fi
(
  cd "$1"
  git init -q --bare "$tmp/mirror"
  export GIT_ALTERNATE_OBJECT_DIRECTORIES="$1/.git/objects" GIT_DIR="$tmp/mirror"
  awk '{print "create", $2, $1}' "$tmp/refs" | git update-ref --stdin
  git symbolic-ref HEAD "refs/heads/$2"
  git update-ref refs/codeden/staged "$(git commit-tree "$index" -p "$head" -m index)"
  git update-ref refs/codeden/working "$(git commit-tree "$tree" -p "$head" -m working)"
  git bundle create "$tmp/recovery.bundle" --all
)
test "$(stat -c %s "$tmp/recovery.bundle")" -le "$3" || exit 46
unpack "$tmp/trial" "$2" "$before"
contents "$1" > "$tmp/before"
contents "$tmp/trial" > "$tmp/after"
cmp -s "$tmp/before" "$tmp/after" || exit 47
test "$(fingerprint "$1" "$2")" = "$before" || exit 45
printf '%s %s\n' "$before" "$(sha256sum "$tmp/recovery.bundle" | cut -d' ' -f1)"
cat "$tmp/recovery.bundle"
`;

export const checkGit =
  common +
  `
test "$(fingerprint "$1" "$2")" = "$3" || exit 45
`;

// Refuse a different or linked parent and any unrelated checkout.
export const vacantGit = `
set -eu
root=/workspace/home/.codeden/ws
test -d "$root" && test "$(cd "$root" && pwd -P)" = "$root" || exit 41
test -z "$(ls -A -- "$root")" || exit 45
`;
export const parkGit =
  checkGit +
  `
root=/workspace/home/.codeden/ws
test "$(cd "$root" && pwd -P)" = "$root" || exit 41
test "$(dirname -- "$1")" = "$root" && test "$(ls -A -- "$root")" = "$(basename -- "$1")" || exit 45
test ! -L "$1" && test "$(fingerprint "$1" "$2")" = "$3" || exit 45
rm -rf --one-file-system -- "$1"
` +
  vacantGit;

export const importGit =
  common +
  `
cat > "$tmp/recovery.bundle"
test "$(sha256sum "$tmp/recovery.bundle" | cut -d' ' -f1)" = "$4" || exit 45
unpack "$1" "$2" "$3"
git -C "$1" remote add origin "$5"
`;
