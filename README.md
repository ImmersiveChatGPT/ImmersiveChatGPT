# Immersive ChatGPT

Chrome Manifest V3 extension using Chrome's native Side Panel and the official ChatGPT website.

## V3 relationship model

- `websiteBindings` is the source of truth for Website → Conversation relationships.
- Each Website has at most one active GPT Conversation.
- One GPT Conversation may be associated with multiple Websites.
- Every Tab displaying the same Website is synchronized to that Website's current GPT.
- When a Tab carrying GPT A navigates to a Website currently linked to GPT B, GPT A takes over the destination Website. Other Tabs on that Website switch to GPT A; GPT B keeps its other Website links.
- `tabContexts` stores each Tab's current Conversation and current Website context. Owner / Viewer remains independent of Website mappings.
- `workspaceState` stores one global GPT for participating Chrome New Tab / blank-page Tabs without a Website.
- Creating a new global conversation updates participating no-Website Tabs. A pending global replacement can restore the previous GPT if its initiating Tab closes before a new URL is captured.
- `creationClaims` coordinates pending Website replacement and first-valid-URL arbitration.

## Product rules

1. Website keys are normalized hostnames: lowercase and remove only a leading `www.`. Other subdomains remain distinct (`mail.google.com`, `drive.google.com`, and `docs.google.com` are separate).
2. A Website can point to only one active GPT Conversation; one GPT Conversation can be pointed to by multiple Websites.
3. The Website's current mapping is authoritative for all Tabs already displaying that Website.
4. When a Tab carrying a GPT navigates to a different Website, its current GPT becomes that Website's latest mapping, replacing the previous mapping if necessary. All Tabs on the destination Website immediately switch to that GPT.
5. Replacing a Website mapping does not delete the displaced GPT if other Website bindings, Tabs, or the global workspace still reference it.
6. Chrome New Tab / blank-page Tabs that participate in the Side Panel share one global GPT. A newly captured `/c/{id}` URL becomes the global GPT for those Tabs.
7. A global new-chat transition is pending until ChatGPT produces a real `/c/{id}` URL. If the initiating Tab closes before that URL appears, the previous global GPT is restored when available.
8. Navigating from a global New Tab / blank page into a Website carries the Tab's current GPT into that Website and can replace its existing mapping.
9. Navigating from a Website to Chrome's New Tab page preserves the Website binding and makes that Tab's current GPT the global workspace GPT.
10. On a ChatGPT native conversation page with linked Websites, the Side Panel shows the Website Launcher. With no linked Websites, the extension opens only the Floating Control Center.
11. If an Owner Tab closes while Viewers remain, the most recently active Viewer becomes Owner. If no Tabs remain but Websites or the global workspace still point to the GPT, the local session record remains.
12. Extension cleanup only removes local IndexedDB records and mappings. It never deletes conversations from the user's ChatGPT account.

## Data stores

- `chatSessions`: Conversation URL, ID, Owner, status and timestamps. It does not store a singular `websiteKey`.
- `websiteBindings`: `websiteKey` primary key and `conversationId` non-unique index.
- `tabContexts`: `tabId` primary key, `conversationId`, `websiteKey`, pending replacement state and activity timestamp.
- `creationClaims`: per-Website pending / winner arbitration records.
- `workspaceState`: one `global` record with `status`, `conversationId`, and pending replacement metadata.

## Database upgrade

IndexedDB schema version 3 preserves the V2 Website binding model and adds `workspaceState` for the shared global GPT workspace. V1 `chatSessions.websiteKey` data is migrated into `websiteBindings`, and existing V2 Website mappings are preserved. Existing website bindings are preserved when a migration conflict occurs. The old `chrome.storage.local.siteChatMappings` key is retained; the one-time migration copies its entries without imposing a one-Website-per-GPT restriction.

## Manual acceptance tests

1. **Website-wide synchronization:** Open LinkedIn in two Tabs. Create GPT A in one Tab and confirm both Side Panels display GPT A.
2. **Same-Website replacement:** Create GPT B from either LinkedIn Tab. Confirm the LinkedIn mapping changes to GPT B and both Tabs switch to GPT B without manual refresh.
3. **Many Websites / one GPT:** With a Tab using GPT A, navigate LinkedIn → YouTube. Confirm both Websites point to GPT A.
4. **Destination Website takeover:** Keep YouTube → GPT A and LinkedIn → GPT B. Navigate a Tab carrying GPT A from YouTube to LinkedIn. Confirm LinkedIn is replaced with GPT A, all LinkedIn Tabs switch to GPT A, YouTube remains linked to GPT A, and GPT B's other Website bindings remain intact.
5. **Global workspace:** Open two Chrome New Tab pages and activate the Side Panel in both. Confirm they display the same GPT. Create a new chat in one; confirm both switch to its real `/c/{id}` URL.
6. **Global pending rollback:** Start New Chat in the global workspace, then close the initiating Tab before a new Conversation URL appears. Confirm the previous global GPT is restored in remaining participating New Tab pages when its session still exists.
7. **Global-to-Website navigation:** With GPT A in a New Tab Side Panel, navigate that same browser Tab to a Website already linked to GPT B. Confirm GPT A replaces the destination Website mapping and every Tab on that Website switches to GPT A.
8. **Website-to-global navigation:** Navigate a Tab carrying GPT A to Chrome's New Tab page. Confirm the Website binding remains and GPT A becomes the global workspace GPT for participating blank Tabs.
9. **ChatGPT native page:** On a native `/c/{id}` page with no linked Websites, activate the extension and confirm only Floating UI appears. With linked Websites, confirm the Website Launcher opens and shows up to five Websites.
10. **Owner handoff and retention:** Close an Owner Tab while a Viewer remains; the most recently active Viewer becomes Owner. Confirm sessions remain while referenced by Websites or the global workspace.
11. **Migration:** Upgrade from V0.6.0 with several Tabs on the same Website. Confirm existing Website mappings are retained and all Tabs converge to the Website's current GPT.

## Validation status

- JavaScript syntax, manifest JSON, relative module imports, and retained visual assets are checked before packaging.
- IndexedDB transactions and real Chrome Side Panel / multi-Tab behavior still require end-to-end verification in Chrome. The current build environment could not complete a headless Chromium IndexedDB run.
- Before publishing, run the V0.7.0 acceptance plan, especially V2→V3 database upgrade, same-Website takeover, global pending rollback, ChatGPT launcher availability, and Service Worker restart recovery.


## Pending Replacement lifecycle (0.3.1)

When a user starts New Chat from a real Conversation URL, the extension atomically:

1. Detaches the current Tab from the old Conversation.
2. Releases only the current Website binding, and only if it still points to that old Conversation.
3. Preserves all other Website bindings and other Tabs using the old Conversation.
4. Stores a durable `pending-replacement` Tab context.
5. Waits on ChatGPT's native new-chat page until a real `/c/{id}` URL is captured.

The pending target follows the Tab's latest actual Website. Navigating to a browser-internal page clears the pending Website target; navigating to an HTTP(S) Website updates it. A newly captured Conversation is bound only to the Website active at capture time. No placeholder Conversation URL is generated, and the user's ChatGPT account history is not deleted. The Tab-local pending state is durable, while the Website-level arbitration claim has a 30-minute lease so an abandoned pending Tab cannot block a Website indefinitely. On browser startup and extension updates, stale Tab contexts are reconciled against live Chrome Tabs so orphaned pending claims do not remain indefinitely.


## Pending Replacement lifecycle (0.3.2)

- Clicking New Chat is treated as an explicit request to leave the current Conversation. The current Tab is detached from the old Conversation immediately.
- Only the current Website binding is released, and only if it still points to the Conversation being left. Other Websites pointing to that Conversation remain bound.
- The current Tab stores a durable `pendingReplacement` context with its previous Conversation ID and current replacement Website target. No synthetic Conversation ID or URL is created.
- The replacement target follows the Tab's actual location. If it navigates to another HTTP(S) Website, that Website becomes the target. If it navigates to a browser-internal page, the target becomes `null`.
- The first valid new ChatGPT `/c/{id}` URL is captured and bound to the Website active at capture time, subject to the Website's pending-replacement arbitration claim. With no Website, the new Conversation remains pending/unbound until the Tab later navigates to a Website.
- Pending state survives Service Worker suspension because it is stored in IndexedDB. Browser startup and extension update reconciliation remove contexts for Tabs that no longer exist.
- A Tab only removes a pending Website claim that it initiated; it cannot delete another Tab's pending claim.
- Closing a pending Tab cancels its local pending state. The extension never deletes ChatGPT account conversations.


## Floating Control Center (0.4.1)

The extension action uses a per-Tab three-step interaction:

1. First click opens the native ChatGPT Side Panel.
2. Second click opens the floating control center on the current webpage.
3. Third click closes only the floating control center; the Side Panel remains open.

The floating panel directly reproduces the visual language of the supplied iPhone Settings references. Its Dark switch affects only the floating panel, not the ChatGPT website or the browser page. The page behind the panel receives a frosted-glass blur and dim layer. The backdrop is click-through: clicking the webpage closes the panel without cancelling the website's original event.

### Floating panel sizing and placement

Edit the `CONFIG` object near the top of `floating/floating-control.js`:

- `panelWidthViewportHeightRatio`: panel width as a ratio of the webpage viewport height.
- `topOffsetWidthRatio`: top offset as a ratio of panel width.
- `rightOffsetWidthRatio`: right offset as a ratio of panel width.
- `backdropBlurPx`: frosted blur strength in pixels.
- `backdropSaturate`: saturation applied to the blurred page.
- `backdropDimOpacity`: background dim opacity (V0.5.0 default: `0.42`).
- `oneTimePriceUsd`: the one-time USD price displayed in the free-trial note (current default: `120`). Change only this number to update the displayed price.
- `minPanelWidth` / `maxPanelWidth`: safety limits for narrow and very tall windows.

All internal typography, controls, spacing, and prompt rows scale using the panel-width-derived `--ic-scale` value.

### Extension icon

The project includes one replaceable icon file: `icons/icon.png` (128×128 PNG). To use your own icon:

1. Open the extracted project folder `ImmersiveChatGPT/icons/`.
2. Prepare a square PNG image at exactly 128×128 pixels.
3. Replace the existing `icon.png` with your image. Keep the exact filename `icon.png` and the same folder path; allow the file replacement when prompted.
4. Return to `chrome://extensions/` and click the extension's Reload button.

The manifest already points the toolbar icon and all extension-manager icon sizes to this single file. Chrome scales it down for smaller sizes, so use a simple, high-contrast mark with enough clear space around it. Do not rename the file, change its extension, or edit `manifest.json` for an ordinary icon replacement.

### Feature behavior

- **Hide ChatGPT Sidebar** places a separate, theme-colored overlay over the complete native left `aside`. The overlay fades away on hover and fades back after the pointer leaves. The native sidebar is not translated, resized, or removed from the layout.
- **Background Blur** toggles blur. Background dimming remains enabled while the floating control center is open.
- **Dark** switches only the floating control center between the provided iOS-style dark and light palettes.
- **Prompts** stores up to five local entries. Add and edit forms render inline inside the Prompts card. Selecting a prompt copies its full text; edit and delete controls are icon-only.

Settings are stored locally under `immersiveChatGPT.floatingSettings`. The extension uses `activeTab` plus `scripting` to inject the webpage control center on demand after the user activates the extension; it does not request permanent access to every website. Chrome Web Store pages (`chromewebstore.google.com` and the legacy `chrome.google.com/webstore` path) are intentionally excluded because Chrome prohibits scripting the extensions gallery.

### Free-trial price display

The floating panel displays a quiet `FREE TRIAL` note beneath the existing controls. Its one-time USD price is controlled by `CONFIG.oneTimePriceUsd` near the top of `floating/floating-control.js`; change `120` to the desired whole-dollar amount. This is display copy only: it does not implement a trial timer, payment processing, license validation, or access restriction.


## 0.4.3 visual refinements

- Backdrop blur is intentionally subtle (6px) while the dimming strength remains unchanged in this release.
- Floating panel corners are rounder, and the panel is positioned slightly farther from the top and right edges.
- Prompt editor action labels are centered consistently. Saving briefly displays “已保存” in the saved prompt row; copying briefly displays “已复制” in the same location.


## 0.4.4 refinements

- Prompt “Copied” feedback is exclusive: clicking another prompt clears the previous feedback immediately, and only the latest click can display the feedback.
- Reduced the panel-width-based top and right offsets from 0.055 to 0.045.
- All other visual styling and behavior are unchanged.


## V0.4.5 — ChatGPT DOM features

The ChatGPT-specific features are isolated under `features/`:

- `features/sidebar-mask.js`: hides the complete ChatGPT left `aside` panel and reveals it while the pointer hovers over the left edge or the sidebar.

The feature scripts are loaded before `scripts/chatgpt-theme.js` in `manifest.json`. When ChatGPT changes its DOM, start by reviewing the adapter selectors and the corresponding feature module.

### Replace the extension icon yourself

No icon assets are included or changed by this release. To use your own icon, create an `icons/` folder and add PNG files named `icon16.png`, `icon32.png`, `icon48.png`, and `icon128.png`. Then add the following entries to `manifest.json`:

```json
"icons": {
  "16": "icons/icon16.png",
  "32": "icons/icon32.png",
  "48": "icons/icon48.png",
  "128": "icons/icon128.png"
},
"action": {
  "default_title": "Open Immersive ChatGPT",
  "default_icon": {
    "16": "icons/icon16.png",
    "32": "icons/icon32.png"
  }
}
```

Place these entries at the top level of the manifest (with `action` replacing the existing `action` object). Keep the four files at those exact paths before reloading the extension.


## V0.4.7 update notes

### Sidebar Overlay persistence

The overlay is recreated if removed and re-aligned if the ChatGPT sidebar is replaced or resized. The overlay follows the original `aside[data-app-shell-left-panel-appearance]` / `aside.app-shell-left-panel` element without moving or resizing it. A 260ms cubic-bezier opacity transition provides the fade.

### Extension icon

Replace only `icons/icon.png` with your own 128×128 PNG. The manifest already uses that single file for the toolbar and extension-manager icon sizes. No JSON edits are required.


## V0.6.0 — Website Launcher

When the user is on a native ChatGPT conversation URL (`/c/{id}`), the extension Side Panel displays the websites linked to that conversation. The panel title is **Linked to this chat** and shows at most five websites, ordered by their latest active page.

Each website binding can now store:
- `lastPageUrl`: the concrete page to restore.
- `lastVisitedAt`: the timestamp used to order linked websites.

These are additive fields in the existing IndexedDB V2 `websiteBindings` store; no destructive migration or new permission is required. Old bindings are initialized from matching live Tabs when possible, otherwise they fall back to the website homepage.

On the ChatGPT new-chat home (`/`), clicking the extension icon displays only Floating UI. On an existing conversation with no linked websites, the Side Panel shows an explicit linking action. After the user chooses it, the current Tab is associated with that GPT; subsequent website navigations in the same Tab establish links, with the latest visited site appearing first.

Selecting a linked website validates the current conversation and binding, attaches the Tab to the selected GPT, restores the saved concrete page in the current Tab, and switches the Side Panel back to the normal ChatGPT conversation view.

No Chrome History API is used. Website page URLs remain in local IndexedDB.


## V0.7.0 — Shared GPT Workspace

### Relationship rules
- Each Website has one current GPT conversation, shared by every open Tab displaying that Website.
- One GPT conversation may be linked to multiple Websites.
- If a Tab carrying GPT A navigates to a Website linked to GPT B, GPT A takes over the destination Website and all Tabs on that Website switch to GPT A. GPT B keeps its other Website links.
- Chrome New Tab / blank pages share a persisted global GPT workspace. When a new conversation is created there, participating no-Website Tabs switch to the new real conversation URL.
- If a global new-chat replacement is abandoned by closing its initiating Tab before a new conversation URL is captured, the previous global GPT is restored when available.

### ChatGPT native page
- On `chatgpt.com/` or an unlinked native conversation, the extension opens only the Floating Control Center.
- On a native conversation with linked Websites, the Side Panel opens the existing Website Launcher.

### Data migration
- IndexedDB schema is now V3. A new `workspaceState` object store persists the global workspace pointer independently from Website bindings. Existing V2 Website mappings are retained. Existing Tab contexts are reconciled during extension update or browser startup so each Website converges to one GPT.

### Pricing copy
- The FREE TRIAL sentence now reads: “After the trial, pay $120 as a one-time fee to unlock permanent use, ongoing maintenance, and future updates.”
- The displayed price remains controlled by `CONFIG.oneTimePriceUsd` in `floating/floating-control.js`.
