import { describe, expect, it } from 'vitest';
import { deriveReplicate } from './mutationSample';

describe('deriveReplicate', () => {
  it('preserves terminal numeric replicates', () => {
    expect(deriveReplicate('TFMN1.fba.1')).toBe('1');
  });

  it.each(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'])('reads %s replicate before a transfer suffix', replicate => {
    expect(deriveReplicate(`EASyUnchar22.LdgoA3.${replicate}.T504`)).toBe(replicate);
  });

  // The LIMS Seq_samples mirror uses the compact form in EASyUnchar22 and
  // EASyTwist25 (gh issue #16); the dotted form above is the Samples.Name form.
  it.each(['A', 'J'])('reads compact %s replicate from the Seq_samples name', replicate => {
    expect(deriveReplicate(`EASyUnchar22.LdgoA3${replicate}.T504`)).toBe(replicate);
    expect(deriveReplicate(`EASyTwist25.LdgoATlarge${replicate}.T207`)).toBe(replicate);
  });

  it('does not read the A in noDNA as a replicate', () => {
    expect(deriveReplicate('EASyTwist25.noDNA.T203')).toBeUndefined();
    expect(deriveReplicate('EASyUnchar22.noDNA.T474')).toBeUndefined();
  });

  it('reads compact letter replicates and ignores unrelated sample names', () => {
    expect(deriveReplicate('EASyUnchar22.LdgoA3A.T504')).toBe('A');
    expect(deriveReplicate('EASyUnchar22.LdgoA3K.T504')).toBeUndefined();
    expect(deriveReplicate('unstructured')).toBeUndefined();
  });
});
