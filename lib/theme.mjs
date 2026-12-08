// The visual theme of the page: colours, fonts and an optional symbol in the header.
// Kept in this one file so that a distribution can rebrand the page without touching anything else.
// The colours and fonts follow the visual style of the National Bank of Belgium (nbb.be): NBB blue, navy,
// sky, raspberry for the one highlight, green and yellow for positive and warning, pale surfaces;
// Fraunces headings, Barlow text, JetBrains Mono for code. Fonts are never downloaded: the page uses them
// when they are installed, otherwise the fallbacks. No logo or symbol is included: `symbol` is an inline
// SVG string that a distribution may set.

export const theme = {
    name: "NBB",
    css: `
:root {
  --blue: #004495; --navy: #002d5a; --deep: #00326e; --sky: #29a3ee;
  --accent: #db2269; --accent-dark: #af1b54;
  --ok: #89af44; --warn: #ecbd29;
  --surface-2: #ddebf0; --surface-1: #eef4f6; --surface-0: #f6f7fa; --border: #e9e9e9;
  --text: #1a1a1a; --muted: #656565;
  --stage: linear-gradient(123deg, #00326e 0%, #004495 69%);
  --shadow: 0 4px 24px 0 rgba(0, 50, 110, 0.10);
  --shadow-lifted: 0 16px 48px 0 rgba(0, 50, 110, 0.18);
  --font-head: "Fraunces", Georgia, "Times New Roman", serif;
  --font-text: "Barlow", "Segoe UI", Arial, sans-serif;
  --font-mono: "JetBrains Mono", "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace;
  --status-ready: #89af44; --status-waiting: #ddebf0; --status-in_progress: #004495;
  --status-blocked: #ecbd29; --status-none: #e9e9e9;
}`,
    symbol: "",
};
