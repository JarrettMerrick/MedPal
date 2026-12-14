
export interface ExpertiseParagraph {
  sort_order: number;
  title: string | null;
  content: string;
}

export function parseExpertiseParagraphs(text: string | null | undefined): ExpertiseParagraph[] {
  if (!text || !text.trim()) return [];

  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const paragraphs: ExpertiseParagraph[] = [];
  let currentTitle: string | null = null;
  let buffer: string[] = [];

  const flush = () => {
    const content = buffer.join('\n').trim();
    if (content) {
      paragraphs.push({ sort_order: paragraphs.length, title: currentTitle, content });
    }
    buffer = [];
    currentTitle = null;
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const titleMatch = line.match(/^##\s+(.+)$/);
    if (titleMatch) {
      flush();
      currentTitle = titleMatch[1].trim();
      continue;
    }
    if (line.trim() === '') {
      if (buffer.length > 0) flush();
      continue;
    }
    buffer.push(line);
  }
  flush();
  return paragraphs;
}
