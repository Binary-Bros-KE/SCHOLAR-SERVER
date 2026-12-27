# School appearance

Institution Super Admins (including the legacy owner workspace) open **System → Appearance**. Select brand and accent colors, a font, page background and card/list background. Presets, a color picker and six-digit hex input are available. Changes preview throughout the current app. **Save theme** applies them to the school; leaving the tab discards an unsaved preview. Reset to default also requires saving. Reload saved theme discards the draft and retrieves the current server version.

Each school's PostgreSQL record is independent. Students, tutors and other staff inherit the saved theme on sign-in or refresh, without permission to change it. A bound tenant's login also receives its theme from the public session response. The unbound login uses Scholar's default. Platform ADMIN and the public WEBSITE keep their independent appearance. The official Scholar logo is unchanged.

No theme settings are stored in localStorage, a service worker or an offline queue. Saves require the authenticated API, CSRF and active school access. Version checks reject concurrent overwrites, operation receipts permit safe retries, and the audit event commits in the same transaction. Migration 025 creates `institution_appearance` and `appearance_commands`.

## Component rules

All institution modules must use semantic CSS variables or utility classes. No feature-specific hex colors or fixed font families. `npm run check` enforces this boundary and checks generated text contrast.

| Purpose | Classes / variables |
| --- | --- |
| Primary actions | `bg-primary text-on-primary`, `--color-primary` |
| Accent highlights | `bg-accent text-on-accent`, `--color-accent` |
| Page canvas | `bg-background`, `--color-background` |
| Panels, tables, forms | `bg-surface`, `--color-surface`, `--color-text` |
| Supporting surfaces | `bg-secondary`, `--color-surface-alt` |
| Readable colored text | `text-primary`, `text-accent` |
| Supporting text / borders | `text-secondary`, `border-theme` |
| Navigation | `--color-sidebar-*` |
| Errors / warnings | `--color-danger-*`, `--color-warning-*` |
| Typography | `--font-body` |

Brand and accent foregrounds are generated for contrast. Text colors, muted text, borders, navigation and soft surfaces are derived centrally in `REACT/src/lib/theme.ts`. Defaults before the API loads are in `theme-defaults.css`; regenerate that file from `themeTokens(DEFAULT_THEME)` when changing default token generation. Print styles use legible neutral document colors.

Eight locally hosted Latin font subsets are included: Jost, Inter, Poppins, Manrope, DM Sans, Space Grotesk, Playfair Display and Space Mono. Licenses and provenance are under `REACT/public/fonts`. Runtime rendering does not contact Google Fonts. `npm run fonts:fetch` is an explicit developer asset-refresh command requiring internet; builds use the committed assets.

## Verification

From REACT: `npm run build` checks types, independent app imports, semantic styling and generated foreground contrast.

From SERVER: `npm run test:appearance` exercises validation, two-school isolation, roles, stale writes, idempotency, audit rollback and bound-tenant theme delivery. `npm run test:ui:appearance` additionally uses disposable PostgreSQL, Vite and installed Microsoft Edge to verify preview, navigation reset, persistence, inherited themes, mobile layout, dark surfaces and all bundled fonts. Fixtures never change the local development school's saved theme.
