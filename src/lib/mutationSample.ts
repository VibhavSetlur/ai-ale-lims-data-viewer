export function deriveReplicate(sampleName: string | null): string | undefined {
  if (!sampleName) return undefined;

  // Older lineages end in a numeric replicate (for example, `TFMN1.fba.1`).
  const terminalNumeric = sampleName.match(/\.(\d+)$/);
  if (terminalNumeric) return terminalNumeric[1];

  // Sequenced samples often retain the transfer suffix, so accept both an
  // explicit replicate segment (`LdgoA3.A.T504`) and a compact terminal letter
  // (`LdgoA3A.T504`, `LdgoATlargeA.T207`). Letter replicates are limited to the
  // A-J plate range. The compact letter must follow a lowercase/digit token, so
  // word endings such as `noDNA.T203` are not mistaken for replicate A.
  const beforeTransfer = sampleName.match(/\.([A-J]|\d+)\.T\d+(?:\.[A-Za-z]\w*)?$/i);
  if (beforeTransfer) return beforeTransfer[1];
  const compactLetter = sampleName.match(/(?:[a-z0-9])([A-J])\.T\d+(?:\.[A-Za-z]\w*)?$/);
  return compactLetter?.[1];
}
