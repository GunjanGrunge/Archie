# Third-party notices

This file lists the third-party material the archie plugin uses or installs, with the licence information as found when the plugin was built. It is a plain summary, not legal advice. Where it says "see the vendor terms", read the vendor's own text; vendors can change their terms at any time.

## 0. Archie itself

Archie (code, documentation, and the logo and name) is copyright 2026 Gunjan and released under the Apache License 2.0; the full text is in the `LICENSE` file at the repository root. The logo files in `assets/` and the name Archie are released under the same licence, with no additional trademark restriction.

The sections below cover third-party material only.

## 1. Vendor icon sets (not redistributed)

This plugin does **not** contain, bundle or redistribute any Microsoft, Amazon or Google icon. On first use, the user's own machine downloads the official packs from the vendors' sites into a local cache (see the README, "Icons") and the renderer draws diagrams with them. Nothing from the vendors is committed to this repository.

| Provider | Icons | Downloaded from (`renderer/src/icons/sources.json`) | Vendor page and terms |
| --- | --- | --- | --- |
| Microsoft Azure | Azure Architecture Icons (Azure public service icons, V25) | https://arch-center.azureedge.net/icons/Azure_Public_Service_Icons_V25.zip | https://learn.microsoft.com/en-us/azure/architecture/icons/ |
| Amazon Web Services | AWS Architecture Icons (release of 31 July 2026) | https://d1.awsstatic.com/onedam/marketing-channels/website/public/shared/architecture-icon-release/Icon-package_07312026.5846e92413caa21490223536cc97f1269e44fa92.zip (the URL changes with each quarterly release) | https://aws.amazon.com/architecture/icons/ and the AWS Trademark Guidelines, https://aws.amazon.com/trademark-guidelines/ |
| Google Cloud | Core product icons (2025) and legacy console icons | https://services.google.com/fh/files/misc/core-products-icons.zip and https://services.google.com/fh/files/misc/google-cloud-legacy-icons.zip | https://cloud.google.com/icons (general terms: https://policies.google.com/terms) |

What the vendors' published terms say, as read when the plugin was built (see the vendor terms for the full and current text):

- **Microsoft.** Microsoft permits the use of the icons in architectural diagrams, training materials or documentation; copying, distributing and displaying them is allowed only for that permitted use unless Microsoft grants explicit permission; all other rights are reserved. Microsoft's guidelines say not to crop, flip, rotate or distort the icons, and not to use Microsoft product icons to represent your own product or service. No attribution is required, and Microsoft recommends placing the product name near its icon. The download also contains Microsoft's terms of use as a PDF.
- **AWS.** AWS allows customers and partners to use the icons to create architecture diagrams and to place them in materials such as whitepapers, presentations, data sheets and posters. The AWS Trademark Guidelines say the logo images must not be altered, and that the licence to use AWS marks cannot be transferred or sublicensed. No attribution is required for diagram use. Redistribution or bundling of the icon package is not granted by the text read.
- **Google Cloud.** Google offers the icons "to build your own architectural diagrams or reference architectures". No icon-specific licence or redistribution terms were found, so redistribution is treated as not granted. Google's general brand guidance says not to alter its icons. No attribution requirement is stated.

Because none of the three vendors clearly grants redistribution, the plugin only downloads the packs to the user's machine and never ships them.

Required attribution: none of the three vendors requires attribution for diagram use. If you publish a diagram, consider noting the following, which is accurate for what this plugin does: "Cloud service icons are the property of their respective owners (Microsoft, Amazon Web Services, Google) and are used here as published by them."

Rules the plugin follows:

- Icons are used unmodified in shape and colour. The only changes are technical: element ids, class names and `url(#...)` references are namespaced so several icons can share one page, and the markup is sanitised (scripts, external references and anything outside an allow-list of SVG elements and attributes are removed). Icons are scaled uniformly, never recoloured or distorted.
- No endorsement is implied. The plugin never claims that a vendor sponsors, endorses or is affiliated with the plugin or with a diagram.
- Diagrams made with the plugin, and how they are used or published, are the responsibility of the person who makes them. Check the vendors' terms for your use, for example before putting icons in a product, a logo or a paid offering.

Trademarks: Microsoft, Azure and Microsoft Entra are trademarks of the Microsoft group of companies. AWS, Amazon Web Services and the AWS service names are trademarks of Amazon.com, Inc. or its affiliates. Google, Google Cloud and the Google Cloud product names are trademarks of Google LLC. All other names are the property of their owners. This plugin is not affiliated with, endorsed by or sponsored by any of them.

## 2. Built-in neutral shapes

The neutral shapes with ids `generic.*` and `onprem.*` (user, internet, service, database, server, storage, network, security, queue, monitor, api, container, function, datacenter, on-premises server, firewall) are original drawings created for this plugin. They are not derived from any vendor icon.

## 3. Font: Noto Sans

The renderer draws text in PNG and JPEG output with Noto Sans (Regular and Bold). The font is not stored in this repository. It arrives through the npm package `@expo-google-fonts/noto-sans` (exact version 0.4.2), which is listed in `dependencies` of `renderer/package.json` and is therefore installed on the user's machine by `npm ci` on the first run. The plugin does not itself redistribute the font files; the npm package carries them together with their licence files. The font is read from `node_modules` at render time and is not embedded in the output files (PNG and JPEG contain only the rendered pixels).

- Font software: Noto Sans, Copyright 2022 The Noto Project Authors (https://github.com/notofonts/latin-greek-cyrillic). Licensed under the SIL Open Font License, Version 1.1, https://scripts.sil.org/OFL (FAQ and full text there). The full licence text is installed with the package as `renderer/node_modules/@expo-google-fonts/noto-sans/LICENSE_FONT`.
- Summary of the OFL 1.1 (not a substitute for its text): the font may be used, studied, copied, embedded, modified and redistributed, including with software, free of charge; it may not be sold by itself; each copy that is redistributed must carry the copyright notice and the licence; modified versions must not use a Reserved Font Name and must stay under the OFL; the licence does not apply to documents made with the font.
- The npm wrapper package `@expo-google-fonts/noto-sans`: MIT licence, Copyright (c) 2020 Expo. The package declares its licence as "MIT AND OFL-1.1". Its MIT text is installed as `LICENSE` in the same folder.

If you redistribute a copy of the plugin together with its `node_modules` folder, keep those two licence files with it.

## 4. npm dependencies

Runtime dependencies are installed by `npm ci` from the committed `renderer/package-lock.json`; none of them is stored in this repository. The table lists every package in the production dependency tree (`npm ls --omit=dev`), with the licence read from each installed `package.json`. Direct dependencies are marked.

| Package | Version | Licence | Direct |
| --- | --- | --- | --- |
| @expo-google-fonts/noto-sans | 0.4.2 | MIT AND OFL-1.1 (see section 3) | yes |
| @resvg/resvg-wasm | 2.6.2 | MPL-2.0 | yes |
| @types/node | 18.19.130 | MIT | no (via pptxgenjs) |
| core-util-is | 1.0.3 | MIT | no |
| elkjs | 0.9.3 | EPL-2.0 | yes |
| fflate | 0.8.4 | MIT | yes |
| https | 1.0.0 | ISC | no (via pptxgenjs) |
| image-size | 1.2.1 | MIT | no (via pptxgenjs) |
| immediate | 3.0.6 | MIT | no |
| inherits | 2.0.4 | ISC | no |
| isarray | 1.0.0 | MIT | no |
| jpeg-js | 0.4.4 | BSD-3-Clause | yes |
| jszip | 3.10.2 | MIT OR GPL-3.0-or-later (dual) | no (via pptxgenjs) |
| lie | 3.3.0 | MIT | no |
| pako | 1.0.11 | MIT AND Zlib | no |
| pptxgenjs | 3.12.0 | MIT | yes |
| process-nextick-args | 2.0.1 | MIT | no |
| queue | 6.0.2 | MIT | no |
| readable-stream | 2.3.8 | MIT | no |
| safe-buffer | 5.1.2 | MIT | no |
| setimmediate | 1.0.5 | MIT | no |
| string_decoder | 1.1.1 | MIT | no |
| undici-types | 5.26.5 | MIT | no |
| util-deprecate | 1.0.2 | MIT | no |
| zod | 3.25.76 | MIT | yes |

Licences that are not plainly permissive, flagged explicitly:

- **@resvg/resvg-wasm (MPL-2.0)** and **elkjs (EPL-2.0)** are weak-copyleft licences (file-level). Both are used unmodified, as installed dependencies, and are not copied into this repository. If you redistribute them or modify them, the MPL-2.0 and EPL-2.0 terms for those files apply; the sources are at https://github.com/yisibl/resvg-js and https://github.com/kieler/elkjs (check each package's repository field for the current location).
- **jszip (MIT OR GPL-3.0-or-later)** is offered under a choice of licences. This plugin uses it under the MIT option; the GPL option is not taken.
- No dependency in the production tree is GPL-only, AGPL, LGPL or of unknown licence.

Development dependencies (not installed for use, only for building and testing): `typescript` (Apache-2.0), `vitest` (MIT) and its transitive tools, `@types/node`, `@types/pngjs`, `pngjs`, `parse5`, `fast-xml-parser` (all MIT or similarly permissive). The platform-specific optional builds of `esbuild`, `rollup` and `fsevents` are not installed on every machine, so their `package.json` could not be read here; their parent packages are MIT. No installed development package is GPL, AGPL or LGPL.
