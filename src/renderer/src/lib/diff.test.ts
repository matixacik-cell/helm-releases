import { describe, expect, it } from 'vitest'
import { parseDiff } from './diff'

const SAMPLE = `diff --git a/site/index.html b/site/index.html
index 1111111..2222222 100644
--- a/site/index.html
+++ b/site/index.html
@@ -1,3 +1,4 @@
 <h1>Hi</h1>
-<p>old</p>
+<p>new</p>
+<p>more</p>
 <footer></footer>
\\ No newline at end of file
diff --git a/notes.txt b/notes.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/notes.txt
@@ -0,0 +1 @@
+hello
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 4444444..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/logo.png b/logo.png
index 5555555..6666666 100644
Binary files a/logo.png and b/logo.png differ
`

describe('parseDiff', () => {
  it('reads files, statuses, counts and line numbers', () => {
    const files = parseDiff(SAMPLE)
    expect(files.map((f) => [f.path, f.status, f.adds, f.dels, f.binary])).toEqual([
      ['site/index.html', 'modified', 2, 1, false],
      ['notes.txt', 'added', 1, 0, false],
      ['gone.txt', 'deleted', 0, 1, false],
      ['logo.png', 'modified', 0, 0, true]
    ])
    const lines = files[0]!.hunks[0]!.lines
    expect(lines).toEqual([
      { kind: 'ctx', text: '<h1>Hi</h1>', oldNo: 1, newNo: 1 },
      { kind: 'del', text: '<p>old</p>', oldNo: 2 },
      { kind: 'add', text: '<p>new</p>', newNo: 2 },
      { kind: 'add', text: '<p>more</p>', newNo: 3 },
      { kind: 'ctx', text: '<footer></footer>', oldNo: 3, newNo: 4 }
    ])
    expect(files[2]!.path).toBe('gone.txt')
  })

  it('handles an empty diff', () => {
    expect(parseDiff('')).toEqual([])
  })
})
