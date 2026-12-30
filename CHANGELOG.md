# Changelog

Changes of the open edition. Earlier releases were not published.

## 0.22.1 (2026-12-30)

Maintenance release without changes to this component.

## 0.22.0 (2026-12-29)

### Features

* announce the confirmation link for an unconfirmed contact address
* **form:** let citizens save their entries on this device and continue later
* show all status changes and corrections of a case as a timeline

### Bug Fixes

* **form:** keep a typed address when the form does not take the current sign-in
* **form:** keep a typed address when the sign-in does not bring it along
* **ui:** shorten the confirmation notices and tie the one before submitting to the button

## 0.21.1 (2026-12-28)

Maintenance release without changes to this component.

## 0.21.0 (2026-12-27)

The version number follows the joint release; this release adds no new features to the open edition.

### Bug Fixes

* **auth:** recognise a wrong code by its status and put the focus on the email field
* **auth:** say why a sign-in code was refused and announce it once
* **casework:** end the remembered search with the session on every staff page
* **casework:** keep the page of the list, drop filters without cases and forget the search on sign-out
* **casework:** mark protected applicant addresses and keep the list view after opening a case
* **form:** ask before a reload when only the contact details changed after a prepared sign-in
* **form:** ask for an email address by the same rule as the server
* **form:** verify the check digits of an IBAN and name the expected format
* **i18n:** give the upper limit of the waiting time
* **i18n:** name the waiting time and shorten the format hints
* **public:** keep the legal links, find forms by verb and warn before a reload drops entries

## 0.20.2 (2026-12-26)

Maintenance release without changes to this component.

## 0.20.1 (2026-12-26)

### Bug Fixes

* **casework:** stop promising that the status note reaches the applicant
* **forms:** count only the applications of the listed forms in the foot line

## 0.20.0 (2026-12-20)

### Features

* **casework:** make event navigation configurable per municipality
* **events:** align rail icons with form markers while scrolling

### Bug Fixes

* **events:** enlarge direction arrows and improve rail contrast
* **events:** extend the paired marker pulse to three seconds
* **events:** open the matching section when an application event fails to load
* **theme:** apply jurisdiction primary colour consistently in admin and clear SSR fallback
* **ui:** correct the cursor of the application event rail
* **ui:** repair event rail arrows

## 0.19.6 (2026-12-18)

### Bug Fixes

* **forms:** show schema file import option on new form page

## 0.19.5 (2026-12-18)

Maintenance release without changes to this component.

## 0.19.4 (2026-12-17)

### Bug Fixes

* **casework:** restore the sticky application event rail with a compact menu fallback
* **table:** unify application event markers with overflow menu
* **ui:** apply UX review fixes and widen reference column

## 0.19.3 (2026-12-17)

Maintenance release without changes to this component.

## 0.19.2 (2026-12-17)

Maintenance release without changes to this component.

## 0.19.1 (2026-12-15)

Maintenance release without changes to this component.

## 0.19.0 (2026-12-15)

Maintenance release without changes to this component.

## 0.18.0 (2026-12-15)

### Features

* **forms:** import WAIMEA, XSD and FormCycle XML form schemas as drafts

### Bug Fixes

* **auth:** restore localized UPinInput OTP step and separate manual demo block

## 0.17.0 (2026-12-12)

The version number follows the joint release; this release adds no new features to the open edition.

### Bug Fixes

* align assistant field eligibility and clear obsolete form data
* enforce schema number input and validate citizen fields on blur
* minimize citizen form data in assistant tool results
* preserve numeric edits and share live schema validation across forms
* remediate vulnerable UI dependencies

### Refactoring

* share partial form rendering and submission validation

## 0.16.0 (2026-12-11)

### Features

* **auth:** hide built-in demo personas per instance and map shared demo account erasure refusal
* **routing:** single-jurisdiction mode with slugless citizen and admin addresses

## 0.15.0 (2026-12-10)

### Features

* add a sidebar to public forms
* restore form entries after sign-in

### Bug Fixes

* correct form sign-in draft recovery

## 0.14.0 (2026-12-10)

### Features

* add jurisdiction font and favicon settings
* apply jurisdiction accent and neutral colors

### Bug Fixes

* harden jurisdiction font proxy and preview

## 0.13.7 (2026-12-10)

Maintenance release without changes to this component.

## 0.13.6 (2026-12-09)

Maintenance release without changes to this component.

## 0.13.5 (2026-12-08)

Maintenance release without changes to this component.

## 0.13.4 (2026-12-07)

### Bug Fixes

* **seo:** sharpen the English search descriptions of the start and municipality pages

## 0.13.3 (2026-12-07)

### Features

* **a11y:** mark fallback form content language while keeping UI controls in active locale (#128)
* **seo:** serve robots.txt, return 404 for unknown files and add start page meta (#269)

### Bug Fixes

* **a11y:** keep native USelect placeholder/value slots, tighten document lang scope and expand tests (#128)
* **seo:** support HEAD on robots.txt, add static HTML meta description and clean up tests (#269)

## 0.13.2 (2026-12-06)

Maintenance release without changes to this component.

## 0.13.1 (2026-12-06)

### Bug Fixes

* **security:** count multipart bodies before parsing in comment uploads and AI compile

## 0.13.0 (2026-12-05)

Maintenance release without changes to this component.

## 0.12.1 (2026-12-05)

Maintenance release without changes to this component.

## 0.12.0 (2026-12-04)

### Features

* **casework:** read the case detail from the staff API

### Bug Fixes

* **casework:** display office names and keep slugs searchable

## 0.11.0 (2026-12-01)

### Features

* **app:** load the new build on the next navigation after a deploy
* **casework:** move assignment and delegation to the staff API
* **casework:** move data corrections and their history to the staff API
* **casework:** move staff messages and internal notes to the staff API
* **casework:** move status, rollback, repair and deadline to the staff API
* **casework:** read the deadline list from the staff API

### Bug Fixes

* **casework:** allow data corrections when the case form is archived
* **casework:** keep the attachments core free of component imports
* **deps:** pin cross-spawn to a patched release

## 0.10.0 (2026-11-30)

Maintenance release without changes to this component.

## 0.9.0 (2026-11-29)

The version number follows the joint release; this release adds no new features to the open edition.

### Bug Fixes

* **form:** align the public form projection and citizen checks with the backend contract

## 0.8.0 (2026-11-26)

### Features

* proxy SSO through the UI origin

### Bug Fixes

* clarify stronger BundID sign-in guidance
* explain insufficient BundID assurance
* harden SSO pass-through and recovery

## 0.7.3 (2026-11-24)

Maintenance release without changes to this component.

## 0.7.2 (2026-11-24)

Maintenance release without changes to this component.

## 0.7.1 (2026-11-24)

### Features

* **casework:** link the product line in the account menu to the product website

### Bug Fixes

* **casework:** keep the case header in view and ring the target after a jump from the list
* **casework:** keep the keyboard focus ring, name the product link with its version, leave card corners alone
