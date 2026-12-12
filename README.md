# TooliTools

A free and open-source set of developer tools built on the shoulders of giants. Built with privacy in-mind for a lightweight experience. Some key points of tooli.tools:

- Open-source
- Privacy respecting
  - No advertising or social trackers
  - No phoning home, **your data stays local** to your browser
- Self-hostable
- Zero Advertisements

<br>

## Tools

| Tool | What it does |
| :--- | :--- |
| JSON Formatter | Validate, pretty-print and minify JSON with a collapsible tree view |
| JSON-XML Converter | Convert data between JSON and XML |
| YAML ⇄ JSON | Convert between YAML and JSON with line-numbered errors |
| Base64 | UTF-8 safe Base64 encode/decode, with a URL-safe option |
| URL Encoding | Percent-encode and decode text |
| JWT Decoder | Inspect a JSON Web Token's header, claims and expiry |
| String Escaper | Escape/unescape for JSON, JavaScript, HTML, XML, CSV, SQL and regex |
| Hashing | MD5, SHA-1, SHA-2, SHA-3, Keccak, BLAKE2b, BLAKE3 and RIPEMD-160 for text or files, with HMAC and checksum verification |
| Password Generator | Cryptographically random passwords with entropy estimates |
| UUID Generator | Bulk v4 UUIDs plus a UUID validator |
| QR Code Generator | QR codes for text, URLs, Wi-Fi, email and phone; PNG/SVG download |
| Timestamp Converter | Unix epoch (s/ms/µs) to and from human-readable dates |
| Cron Explainer | Cron expressions in plain English, with the next run times |
| Number Base Converter | Binary, octal, decimal, hex and any base 2–36 (arbitrary size) |
| Color Converter | HEX, RGB, HSL and HSV with WCAG contrast checks |
| Case Converter | camelCase, snake_case, kebab-case, Title Case and more |
| Character Counter | Characters, words, sentences, character types and reading time |
| Regex Tester | Live match highlighting, capture groups and replacement preview |
| Text Diff | Line and word-level differences, exportable as a unified diff |
| DNS Query | Look up DNS records over DNS-over-HTTPS |
| URL Parser | Split a URL into parts and edit its query parameters |
| Subnet Calculator | IPv4 CIDR ranges, masks, host counts and subnet splitting |

### Adding a tool

1. Add an entry to [`src/data/tools.mjs`](src/data/tools.mjs) (slug, title, description, icon, category, keywords). The home page and page metadata are generated from it.
2. Create `src/pages/<slug>.astro` wrapped in `<Layout slug="<slug>" header>` from `~/layouts/ToolLayout.astro`.
3. Use the shared `tool-*` classes from `src/assets/styles/base.css` and `<CopyButton target="#output-id" />` for outputs.

<br>

<details open>
<summary>Table of Contents</summary>

- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [Acknowledgements](#acknowledgements)
- [Privacy Disclosure](#privacy-disclosure)
- [License](#license)

</details>

<br>

## Contributing

If you have any idea, suggestions or find any bugs, feel free to open a discussion, an issue or create a pull request. That would be very useful for all of us and we would be happy to listen and take action. More info can be [found here](CONTRIBUTING.md).

## Acknowledgements

The tooli.tools website is built on the shoulders of open-source giants, using the [Astrowind](https://github.com/onwidget/astrowind) theme and countless open-source libraries that are credited on the pages where they are used.

## License

Each piece of software is licensed under their respective original licenses. This repo itself is licensed under the most permissive license allowed by the constituent packages.

## Privacy Disclosure

The only data logged per-visit is [performed by github](https://docs.github.com/en/pages/getting-started-with-github-pages/about-github-pages#data-collection), as [Tooli.Tools](https://tooli.tools) is hosted on Github pages.
