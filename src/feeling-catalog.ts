export interface FeelingHelp {
  description: string;
  boundary?: string;
}

function plain(text: string): string {
  return text
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function withBoundary(description: string, boundary: string): FeelingHelp {
  const entry: FeelingHelp = { description };
  if (boundary) {
    entry.boundary = boundary;
  }
  return entry;
}

// Core and middle entries are prose, then an optional Boundary paragraph
// and a Signs list. The pick-time text is the prose plus that Boundary.
function splitProse(text: string): FeelingHelp {
  const boundaryMatch = text.match(/\*\*Boundary:\*\*([\s\S]*?)(?=\n\*\*|\n## |\n### |\n- \*\*|$)/);
  const cut = text.search(/\*{2}(?:Signs|Boundary):\*{2}/);
  const description = plain(cut === -1 ? text : text.slice(0, cut));
  const boundary = boundaryMatch ? plain(boundaryMatch[1]) : "";
  return withBoundary(description, boundary);
}

function splitFiner(text: string): FeelingHelp {
  const marker = text.match(/\*{1,2}Boundary:\*{1,2}/);
  if (!marker || marker.index === undefined) {
    return { description: plain(text) };
  }
  return withBoundary(plain(text.slice(0, marker.index)), plain(text.slice(marker.index + marker[0].length)));
}

/**
 * Pull each wheel word's description and optional Boundary line out of
 * docs/feelings-catalog.md. Signs lists and the near-pairs table are not
 * part of the pick-time text.
 */
export function parseFeelingCatalog(markdown: string): Record<string, FeelingHelp> {
  const entries: Record<string, FeelingHelp> = {};
  const lines = markdown.split("\n");
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    const heading = /^(##|###) (.+)$/.exec(line);
    if (heading) {
      const word = heading[2].trim();
      index += 1;
      if (heading[1] === "##" && word.toLowerCase() === "deliberate near-pairs") {
        break;
      }
      const body: string[] = [];
      while (
        index < lines.length &&
        !lines[index].startsWith("## ") &&
        !lines[index].startsWith("### ") &&
        !lines[index].startsWith("- **")
      ) {
        body.push(lines[index]);
        index += 1;
      }
      entries[word] = splitProse(body.join("\n"));
      continue;
    }

    const bullet = /^- \*\*(.+?)\*\* — (.*)$/.exec(line);
    if (bullet) {
      const parts = [bullet[2]];
      index += 1;
      while (index < lines.length && lines[index].startsWith("  ") && lines[index].trim() !== "") {
        parts.push(lines[index].trim());
        index += 1;
      }
      entries[bullet[1].trim()] = splitFiner(parts.join(" "));
      continue;
    }

    index += 1;
  }

  return entries;
}
