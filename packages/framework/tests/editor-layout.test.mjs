import test from "node:test"
import assert from "node:assert/strict"
import { createEmptyLayout, editorLayoutReducer } from "../frontend/editor-layout/reducer.ts"
import { listAllTabs, listGroups } from "../frontend/editor-layout/tree.ts"

test("market deep links keep their page kind and independent query state", () => {
  let state = createEmptyLayout()
  for (const path of ["/chat", "/chat/market?q=tags%3Aai", "/settings/market?q=author%3Aalice"]) {
    state = editorLayoutReducer(state, { type: "OPEN_TAB", options: { path, homePath: "/chat", hasSettings: true } })
  }
  const tabs = listAllTabs(state.root).map(({ tab }) => tab)
  assert.deepEqual(tabs.map(({ kind }) => kind), ["home", "page", "settings"])
  const market = tabs[1]
  state = editorLayoutReducer(state, {
    type: "UPDATE_TAB_PATH", tabId: market.id, path: "/chat/market?q=tags%3Atool&category=ui",
  })
  const updated = listAllTabs(state.root).map(({ tab }) => tab)
  assert.equal(updated[1].path, "/chat/market?q=tags%3Atool&category=ui")
  assert.equal(updated[0].path, "/chat")
  assert.equal(updated[2].path, "/settings/market?q=author%3Aalice")
})

test("opens tabs, deduplicates by resourceKey, and collapses to null when all closed", () => {
  let state = createEmptyLayout()
  state = editorLayoutReducer(state, {
    type: "OPEN_TAB",
    options: { path: "/chat", title: "New", homePath: "/chat" },
  })
  assert.equal(listGroups(state.root).length, 1)
  const g1 = listGroups(state.root)[0]
  assert.equal(g1.tabs.length, 1)

  // Opening same path focuses instead of duplicating
  state = editorLayoutReducer(state, {
    type: "OPEN_TAB",
    options: { path: "/chat", title: "New", homePath: "/chat" },
  })
  assert.equal(listAllTabs(state.root).length, 1)

  // Closing last tab yields empty root (VS Code empty watermark state)
  state = editorLayoutReducer(state, {
    type: "CLOSE_TAB",
    groupId: g1.id,
    tabId: g1.tabs[0].id,
  })
  assert.equal(state.root, null)
  assert.equal(state.activeGroupId, "")
  assert.equal(state.recentlyClosed.length, 1)

  // Ctrl+Shift+T reopens the closed tab
  state = editorLayoutReducer(state, { type: "REOPEN_CLOSED_TAB" })
  assert.equal(listGroups(state.root).length, 1)
  assert.equal(listAllTabs(state.root).length, 1)
})

test("preview tab reuse and promotion", () => {
  let state = createEmptyLayout()
  state = editorLayoutReducer(state, {
    type: "OPEN_TAB",
    options: { path: "/chat/explorer/edit?path=a.ts", title: "a.ts", preview: true, homePath: "/chat" },
  })
  state = editorLayoutReducer(state, {
    type: "OPEN_TAB",
    options: { path: "/chat/explorer/edit?path=b.ts", title: "b.ts", preview: true, homePath: "/chat" },
  })
  const group = listGroups(state.root)[0]
  assert.equal(group.tabs.length, 1)
  assert.equal(group.tabs[0].title, "b.ts")
  assert.equal(group.tabs[0].preview, true)

  // Promote preview tab, then opening c.ts creates a second tab instead of replacing b.ts
  state = editorLayoutReducer(state, { type: "PROMOTE_PREVIEW_TAB", groupId: group.id, tabId: group.tabs[0].id })
  state = editorLayoutReducer(state, {
    type: "OPEN_TAB",
    options: { path: "/chat/explorer/edit?path=c.ts", title: "c.ts", preview: true, homePath: "/chat" },
  })
  assert.equal(listGroups(state.root)[0].tabs.length, 2)
})

test("multi-direction splits flatten same-direction branches and collapse when emptied", () => {
  let state = createEmptyLayout()
  state = editorLayoutReducer(state, {
    type: "OPEN_TAB",
    options: { path: "/chat/explorer/edit?path=1.ts", title: "1.ts", homePath: "/chat" },
  })
  const g1 = listGroups(state.root)[0]

  // Split right -> 2 horizontal children
  state = editorLayoutReducer(state, {
    type: "OPEN_TAB",
    options: { path: "/chat/explorer/edit?path=2.ts", title: "2.ts", splitDirection: "right", homePath: "/chat" },
  })
  assert.equal(state.root?.type, "branch")
  assert.equal(state.root.direction, "horizontal")
  assert.equal(state.root.children.length, 2)

  // Split right again -> stays a flat 3-child horizontal branch
  state = editorLayoutReducer(state, {
    type: "OPEN_TAB",
    options: { path: "/chat/explorer/edit?path=3.ts", title: "3.ts", splitDirection: "right", homePath: "/chat" },
  })
  assert.equal(state.root?.type, "branch")
  assert.equal(state.root.children.length, 3)

  // Split bottom inside g1 -> vertical nested branch
  state = editorLayoutReducer(state, {
    type: "OPEN_TAB",
    options: { path: "/chat/explorer/edit?path=4.ts", title: "4.ts", targetGroup: g1.id, splitDirection: "down", homePath: "/chat" },
  })
  assert.equal(listGroups(state.root).length, 4)

  // Close groups until 1 remains -> root collapses back to a single EditorGroupNode
  for (const grp of listGroups(state.root).slice(1)) {
    state = editorLayoutReducer(state, { type: "CLOSE_ALL_IN_GROUP", groupId: grp.id })
  }
  assert.equal(state.root?.type, "group")
  assert.equal(listGroups(state.root).length, 1)
})

test("pinned tabs stay first and survive CLOSE_OTHER_TABS", () => {
  let state = createEmptyLayout()
  for (const name of ["a.ts", "b.ts", "c.ts"]) {
    state = editorLayoutReducer(state, {
      type: "OPEN_TAB",
      options: { path: `/chat/explorer/edit?path=${name}`, title: name, homePath: "/chat" },
    })
  }
  const group = listGroups(state.root)[0]
  const tabC = group.tabs.find((t) => t.title === "c.ts")
  const tabA = group.tabs.find((t) => t.title === "a.ts")

  // Pin c.ts -> moves to index 0
  state = editorLayoutReducer(state, { type: "TOGGLE_PIN_TAB", groupId: group.id, tabId: tabC.id })
  assert.equal(listGroups(state.root)[0].tabs[0].title, "c.ts")

  // Close others from a.ts -> keeps a.ts and pinned c.ts
  state = editorLayoutReducer(state, { type: "CLOSE_OTHER_TABS", groupId: group.id, tabId: tabA.id })
  const remainingTitles = listGroups(state.root)[0].tabs.map((t) => t.title)
  assert.deepEqual(remainingTitles, ["c.ts", "a.ts"])
})

test("cross-group drag MOVE_TAB preserves tab ID and splits when dropZone is directional", () => {
  let state = createEmptyLayout()
  state = editorLayoutReducer(state, {
    type: "OPEN_TAB",
    options: { path: "/chat/explorer/edit?path=a.ts", title: "a.ts", homePath: "/chat" },
  })
  state = editorLayoutReducer(state, {
    type: "OPEN_TAB",
    options: { path: "/chat/explorer/edit?path=b.ts", title: "b.ts", homePath: "/chat" },
  })
  const g1 = listGroups(state.root)[0]
  const tabB = g1.tabs.find((t) => t.title === "b.ts")

  // Drag tabB to bottom of g1 -> creates vertical split with same tabB.id (no remount!)
  state = editorLayoutReducer(state, {
    type: "MOVE_TAB",
    sourceGroupId: g1.id,
    tabId: tabB.id,
    targetGroupId: g1.id,
    dropZone: "bottom",
  })
  assert.equal(state.root?.type, "branch")
  assert.equal(state.root.direction, "vertical")
  const groups = listGroups(state.root)
  assert.equal(groups.length, 2)
  assert.equal(groups[1].tabs[0].id, tabB.id)
})
