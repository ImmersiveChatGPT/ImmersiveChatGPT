## 0.7.0 — Shared GPT Workspace

- Enforce one GPT conversation per Website across all open Tabs. Tabs on the same Website are synchronized immediately when its binding changes.
- When a Tab carrying GPT A navigates to a Website currently bound to GPT B, GPT A takes over that Website; all Tabs on that Website switch to GPT A. GPT B remains available through its other Website bindings.
- Add a persisted global workspace for browser New Tab / blank pages. Participating no-Website Tabs share the same GPT, and a newly created global conversation synchronizes across those Tabs.
- Treat a global new-chat transition as a shared pending replacement; closing its initiating Tab restores the previous global GPT when it still exists.
- Upgrade IndexedDB to V3 with a dedicated `workspaceState` store; existing V2 Website bindings and session records are preserved. Existing Tab contexts are reconciled into the new same-Website rule on update/startup.
- Keep ChatGPT native conversation pages on Floating UI only when they have no linked Websites. The Website Launcher Side Panel is enabled only for conversations with at least one linked Website.
- Change only the FREE TRIAL pricing sentence to the confirmed $120 one-time lifetime-use wording. No floating UI layout, styling, animation, or settings behavior changed.

# Changelog

## 0.5.2
- Recover stale Side Panel state after extension updates and version the Side Panel URL to avoid retaining an old panel document.
- Add a readiness handshake for the floating control center; reinject only when the page helper is unavailable.
- Remove the brittle permanent content-script window guard so a fresh extension context can reconnect to an already-open page.
- Treat `Extension context invalidated` during settings persistence as an expected extension-reload condition.
- Reduce only the floating control center outer corner radius from 24px to 18px.
- Set the one-time reference price to USD 112.

## 0.5.1
- Guard against Chrome Web Store pages that cannot be scripted.

## 0.5.1 — Chrome Web Store injection guard

- Explicitly excluded `chromewebstore.google.com` and the legacy `chrome.google.com/webstore` path from floating UI injection, even though both use HTTPS.
- Added a defensive handler for Chrome's specific “extensions gallery cannot be scripted” restriction in case the active Tab navigates to the Web Store between URL validation and script injection.
- Restricted-page clicks now skip injection cleanly; unexpected scripting errors continue to surface for diagnosis.
- No UI styling, session logic, permissions, or ordinary website behavior changed.

## 0.5.0 — Market preview and trial-price presentation

- Increased background dim opacity from 0.28 to 0.42 to create clearer visual separation between the floating control center and the webpage behind it.
- Kept backdrop blur at 6px and saturation at 1.15; no other existing visual settings were changed.
- Added a restrained FREE TRIAL pricing note beneath the existing controls, using the interface's current Dark / Light color tokens and width-based scaling.
- Centralized the displayed one-time price in `CONFIG.oneTimePriceUsd` (`45`); change this one value to update the displayed USD price.
- Bumped the extension version to 0.5.0.

## 0.3.2 - Pending claim ownership hardening

## 0.4.9 — Privacy-focused cleanup and live sidebar theme color

- Removed Quick Paste / Live Selection Sync completely, including webpage text-selection listeners, ChatGPT composer DOM selectors, content-script injection, runtime message bridges, settings UI, and related feature modules.
- Removed the ChatGPT DOM adapter that existed only to support composer injection; Sidebar Mask now locates the sidebar independently.
- Sidebar overlay background is resolved from the active ChatGPT theme on every refresh instead of retaining a cached color.
- Expanded theme observation to watch theme-related class/style/data attributes across the ChatGPT app shell so changing appearance in Settings refreshes the overlay color.
- Preserved the floating control center, Prompt manager, Dark/Light preference, Background Blur, Sidebar Mask animation, and session relationship logic.


- A Tab moving away from a pending Website target only removes the pending-replacement claim it owns; it cannot delete another Tab's claim.
- Closing a pending-replacement Tab only removes the Website claim initiated by that same Tab, preserving another Tab's in-flight replacement.
- Kept the pending Tab state durable in IndexedDB and the Website arbitration lease time-limited.

# Changelog

## 0.4.6 — Live Selection Sync and Sidebar Overlay refinement

- Reworked Quick Paste to stream selection previews during an active mouse drag, throttled to approximately 35 ms, then send a final commit after pointer-up.
- Kept the ChatGPT composer unfocused during drag previews so webpage text selection is not interrupted.
- On pointer-up, restore focus and place the caret immediately before the closing Chinese quotation mark `”`.
- Preserve existing composer content and replace the previous automatic selection snippet until the user manually interacts with the composer.
- Replaced the sidebar slide-away implementation with a separate fixed overlay aligned to the complete `aside[data-app-shell-left-panel-appearance]` region.
- The overlay uses the current ChatGPT surface color and fades away on hover; the native sidebar remains in its original layout and position.
- Added resize, scroll, and theme-change tracking for the overlay without changing the native sidebar's layout styles.
- Removed legacy slide-away styles and hover-edge elements when the new feature initializes.
- Added a single `icons/icon.png` file referenced by all Chrome icon sizes and the toolbar action; replace this one file with the user's own 128×128 PNG.
- Kept the floating control center's visual files and styles unchanged, and preserved the IndexedDB V2 relationship model.

## 0.4.4 — Prompt feedback and panel placement refinement

- Made prompt-copy feedback mutually exclusive: a new click immediately clears the previous “Copied” state, and only the latest copy request may display feedback.
- Kept clipboard writes initiated immediately from the user's click so the latest clicked prompt is the latest requested clipboard value.
- Moved the floating panel slightly closer to the top and right edges by reducing both panel-width-based offset ratios from 0.055 to 0.045.
- No typography, colors, corner radii, control styles, animations, layout, or other feature behavior changed.

## 0.4.3 — Prompt behavior refinement

- Removed the post-save “Saved” feedback; prompt saving is now silent.
- Kept the existing inline copy feedback style and changed its label to “Copied”.
- Newly created prompts are inserted at the top of the list; existing prompts retain their relative order.
- No other UI, styling, or core session behavior changed.

## 0.4.2 — Floating Control Center visual tuning

- Reduced backdrop blur from 18px to 6px and softened saturation while preserving the existing dimming level.
- Increased the floating panel's outer corner radius for a softer, more rounded silhouette.
- Increased top and right offsets so the panel sits farther from the viewport edges.
- Vertically and horizontally centered Cancel / Save button labels with consistent control heights.
- Added brief inline feedback in the prompt's original preview location: “已保存” after a successful save and “已复制” after a successful copy.

## 0.3.1 - Pending Replacement lifecycle hardening

- Made New Chat detachment, current-Website binding release, Owner handoff, and pending state persistence one IndexedDB transaction.
- Kept other Website bindings to the previous GPT intact.
- Kept the Tab-local pending replacement state durable, while giving the Website-level arbitration claim a 30-minute lease so an abandoned pending Tab cannot block that Website indefinitely.
- Added browser-startup and extension-update reconciliation for persisted Tab contexts whose browser Tabs no longer exist.
- Added an explicit pending lifecycle state and replacement start timestamp to Tab contexts.
- Made pending replacements follow the Tab's latest Website, including clearing the target when the Tab navigates to a browser-internal page.
- Reconciled the pending target against the actual Chrome Tab URL when a new GPT URL is captured.
- Kept the native ChatGPT home page visible while waiting; no custom waiting UI or synthetic Conversation URL is created.

## 0.3.0 - V2 relationship model

- Changed the relationship model to support many Websites pointing to one GPT Conversation.
- Kept one active Conversation per Website through the `websiteBindings` primary key.
- Added the non-unique `websiteBindings.byConversationId` index.
- Upgraded IndexedDB from schema V1 to V2 and migrated the legacy `chatSessions.websiteKey` field.
- Made Website mappings independent of Tab contexts and Owner / Viewer roles.
- Reopening an already-attached Tab no longer rewrites the Website's latest mapping.
- Navigating to another Website adds or replaces only that destination mapping; existing Website mappings for the same GPT are retained.
- New Chat now releases only the current Website's mapping. Other Websites can continue pointing to the old GPT.
- A GPT session is retained while any Website or open Tab still references it.
- Added atomic Website binding arbitration for initial creation and New Chat replacement.
- Preserved native ChatGPT Side Panel, iframe, theme-color memory, and the existing URL bridge.

## 0.2.1 - Session lifecycle fix

- Added Pending Replacement handling when ChatGPT returns to its native new-chat route.
- Released the current Website mapping immediately on New Chat.
- Added URL capture and replacement winner coordination.

## 0.2.0 - Core architecture

- Added IndexedDB core modules for Website, Session, and Tab relationship management.
- Added Owner / Viewer handoff logic.


## 0.4.0 — Floating Control Center (2026-11-26)

### Added
- Three-step toolbar interaction: first click opens the native ChatGPT Side Panel; second click toggles the Floating Control Center; third click closes the control center while leaving the Side Panel open.
- iOS Settings-inspired floating preferences panel with Dark/Light appearance scoped only to the floating panel.
- Quick Paste: selected webpage text is forwarded to the matching Tab's ChatGPT composer without auto-submitting.
- Initial ChatGPT sidebar masking prototype with a narrow hover-to-reveal edge (superseded by V0.4.6).
- Background dimming and an optional blur toggle.
- Local prompt/notes manager with a hard limit of five entries, copy, edit, and delete.
- Panel width and offsets are calculated from viewport height and panel width ratios in `floating/floating-control.js` CONFIG.

### Changed
- Added `activeTab` and `scripting` permissions for on-demand injection into the currently active page; no permanent all-sites host permission was added.
- Minimum Chrome version is now 142 to use Side Panel opened/closed lifecycle events for reliable click-cycle state.

### Preserved
- IndexedDB V2 schema and existing session, website-binding, Tab-context, Owner/Viewer, concurrent-creation, and Pending Replacement logic.
- Existing ChatGPT iframe theme-color persistence and native ChatGPT page rendering.

## 0.4.1 — Floating Control Center refinement

- Guard floating UI injection so only HTTP/HTTPS tabs are targeted; Chrome internal pages and other extensions are skipped without throwing an injection error.
- Removed the redundant back control and top-right toast notifications.
- Reduced the floating panel's outer corner radius and added a clearer edge, border, and layered shadow.
- Upgraded the page backdrop to a stronger frosted-glass blur with saturation while keeping it click-through.
- Clicking outside the floating panel now closes the panel without cancelling the website's original click event.
- Moved prompt creation and editing into the Prompts card; removed the separate modal editor.
- Changed saved prompt previews to a single truncated line with an ellipsis.
- Refined edit/delete icon styling and removed text-selection cursors from static UI labels.
- Quick Paste and Hide ChatGPT Sidebar were still provisional in V0.4.1; their confirmed implementations are documented in V0.4.6.


## V0.4.5 — Live Selection Sync and Sidebar Mask modules

- Added a dedicated ChatGPT DOM adapter for composer and left-sidebar selectors.
- Split Live Selection Sync and Sidebar Mask into independent feature modules.
- Live Selection Sync preserves existing composer text, inserts the latest selected webpage text at the saved caret position, wraps it in `“...”`, and never submits it automatically.
- The latest synchronized selection replaces the previous synchronized selection while its insertion range remains intact; manual composer interaction commits that snippet as ordinary user text.
- Sidebar Mask now targets the complete ChatGPT left `aside` element using the supplied `data-app-shell-left-panel-appearance` / `app-shell-left-panel` structure.
- Added sequence numbers to prevent older selection messages from overwriting a newer selection, including after a source-tab reload.
- Kept V0.4.4 floating-panel visuals and settings unchanged.
- Added the dedicated DOM feature modules; the single-file icon configuration was added in V0.4.6.


## V0.4.7 — Live Selection Stability, Persistent Sidebar Overlay, and UI Recovery

- Reworked Live Selection Sync to track the temporary quoted insertion by text offsets instead of relying on fragile DOM Range references.
- Repeated selection previews replace the same tracked text instead of appending duplicate quoted fragments.
- Preview updates do not focus the ChatGPT composer; focus and the caret are restored only after pointer release.
- The committed caret is placed immediately before the final closing quotation mark, and the composer is scrolled to keep the latest text visible.
- Sidebar Overlay now rebinds when ChatGPT replaces or mutates the native sidebar, recreates a removed overlay, and tracks sidebar geometry and theme changes.
- Updated overlay fade timing to a smoother 260ms cubic-bezier transition without moving or resizing the native sidebar.
- Changed the extension icon to a white background with black IC lettering while preserving the existing glyph size and shape. Continue replacing only `icons/icon.png`.
- Fixed Floating Control Center DOM rehydration so existing UI markup is reconnected to its references rather than returning early with null elements.
- Added guards around UI open/close paths to prevent null `classList` errors.
- No changes to the floating panel's visual design, prompt behavior, IndexedDB schema, or website/Tab/GPT relationship model.


## 0.5.3
- New-install defaults: Background Blur on; Hide ChatGPT Sidebar and Dark Mode off.
- Existing saved user preferences are preserved.
- Floating control panel outer corner radius updated to 23px.
- Floating control panel receives a more dimensional layered shadow in dark and light themes.
- One-time price display updated to $120.
- No changes to blur amount, feature behavior, prompt handling, or session data model.
