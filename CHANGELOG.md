# Changelog

Changes of the open edition. Earlier releases were not published.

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
