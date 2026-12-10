# Immersive ChatGPT

Chrome Manifest V3 extension using Chrome's native Side Panel and the official ChatGPT website.

## V2 relationship model

- `websiteBindings` is the only source of truth for Website → Conversation relationships.
- Each normalized Website key is the primary key, so a Website has at most one active Conversation.
- `websiteBindings.byConversationId` is non-unique, so one Conversation can be associated with multiple Websites.
- `tabContexts` independently stores the Conversation currently displayed by each Chrome Tab.
- `chatSessions.ownerTabId` identifies the current Owner. Owner / Viewer is independent of Website mappings.
- `creationClaims` coordinates the first valid URL during initial creation and explicit New Chat replacement.

## Product rules

1. Website keys are normalized hostnames: lowercase and remove only a leading `www.`. Other subdomains remain distinct (`mail.google.com`, `drive.google.com`, and `docs.google.com` are separate).
2. One Website can point to only one active GPT Conversation.
3. One GPT Conversation can be pointed to by multiple Websites.
4. An already-attached Tab keeps its current GPT when its Side Panel is reopened, even if the Website's latest mapping now points to another GPT. Reopening a panel must not rewrite Website mappings.
5. When a Tab that is already using a GPT actually navigates to a different HTTP(S) Website, that GPT is added as the destination Website's current mapping. Other Website mappings for the same GPT are retained. Owner / Viewer identity does not change.
6. Navigating to Chrome's new-tab page or another non-HTTP(S) page does not remove existing Website mappings. A GPT created while no Website is open remains pending and is bound when that same Tab later enters a Website.
7. A Tab with no GPT relationship uses the Website's latest mapping. If no mapping exists, it opens ChatGPT's native new-chat home page.
8. When ChatGPT moves from `/c/{id}` to `/`, only the current Tab's current Website mapping is immediately released. Other Websites pointing to the old GPT remain bound. The current Tab enters `pendingReplacement`.
9. The first valid GPT URL committed for a Website during a pending replacement wins. Other pending Tabs adopt that URL; already-attached Tabs using a different GPT remain on their existing conversation.
10. If an Owner Tab closes while Viewers remain, the most recently active Viewer becomes Owner. If no Tabs remain but Websites still point to the GPT, the local session record remains and its Owner becomes `null`.
11. Replacing one Website's mapping does not delete a GPT session that is still referenced by another Website or an open Tab.
12. Extension cleanup only removes local IndexedDB records and mappings. It never deletes conversations from the user's ChatGPT account.

## Data stores

- `chatSessions`: Conversation URL, ID, Owner, status and timestamps. It does not store a singular `websiteKey`.
- `websiteBindings`: `websiteKey` primary key and `conversationId` non-unique index.
- `tabContexts`: `tabId` primary key and `conversationId` non-unique index.
- `creationClaims`: per-Website pending / winner arbitration records.

## Database upgrade

IndexedDB schema version 2 migrates the V1 `chatSessions.websiteKey` field into `websiteBindings`, adds the non-unique `websiteBindings.byConversationId` index, and removes the obsolete singular session index. Existing website bindings are preserved when a migration conflict occurs. The old `chrome.storage.local.siteChatMappings` key is retained; the one-time migration copies its entries without imposing a one-Website-per-GPT restriction.

## Manual acceptance tests

1. **V1 regression:** Confirm the Service Worker starts, the native Side Panel opens, ChatGPT loads, and the remembered theme still prevents a white flash.
2. **Pending GPT:** Open a Chrome new tab, open the Side Panel, send a message to create GPT A, then navigate that same browser Tab to LinkedIn. Expect LinkedIn → GPT A without creating another conversation.
3. **Multi-Website / one GPT:** With a Tab using GPT A, navigate LinkedIn → YouTube. Expect both LinkedIn → GPT A and YouTube → GPT A to remain.
4. **Replace one Website only:** With LinkedIn → GPT A and YouTube → GPT A, create GPT B from LinkedIn. Expect LinkedIn → GPT B while YouTube → GPT A remains.
5. **Old Tab preservation:** Keep another Tab attached to GPT A, then create GPT B for LinkedIn. The old Tab must continue displaying GPT A. Reopening its Side Panel must not restore LinkedIn → GPT A.
6. **New Tab resolution:** Open a fresh LinkedIn Tab after the replacement. It must display GPT B.
7. **Owner handoff:** Close GPT A's Owner Tab while a Viewer remains. The most recently active Viewer becomes Owner.
8. **Session retention:** Close all Tabs using GPT A while YouTube → GPT A still exists. The local GPT A session record must remain. Remove the final Website binding and confirm the unreferenced local session can be cleaned up.
9. **Concurrent creation:** Open two unassigned Tabs on the same Website and create conversations close together. The first committed valid URL wins; the other unassigned / pending Tab adopts it. Existing Tabs already using a different GPT stay on their current GPT.

## Validation status

- JavaScript syntax, JSON, and module export/import checks are run before packaging.
- IndexedDB transaction behavior and relationship transitions in this 0.3.1 patch have not been runtime-verified in Chrome in the current build environment.
- Final end-to-end checks must be run in the user's Chrome 158 environment, especially the ChatGPT SPA route transition, Service Worker restart recovery, and real multi-Tab timing.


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
- `oneTimePriceUsd`: the one-time USD price displayed in the free-trial note (V0.5.0 default: `45`). Change only this number to update the displayed price.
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

The floating panel displays a quiet `FREE TRIAL` note beneath the existing controls. Its one-time USD price is controlled by `CONFIG.oneTimePriceUsd` near the top of `floating/floating-control.js`; change `45` to the desired whole-dollar amount. This is display copy only: it does not implement a trial timer, payment processing, license validation, or access restriction.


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
