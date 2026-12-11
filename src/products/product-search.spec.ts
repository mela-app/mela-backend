import {
  decodeFeedCursor,
  decodeOffset,
  encodeFeedCursor,
  encodeOffset,
  fuzzyWord,
  likeContains,
  likeStartsWith,
  limitRuns,
  refreshSearchText,
  SEARCH_MAX_OFFSET,
  searchWords,
} from './product-search';

describe('product search', () => {
  describe('searchWords', () => {
    it('lowercases, splits on spaces and punctuation, and drops repeats', () => {
      expect(searchWords('  Red SHOES, red!  size-40 ')).toEqual(['red', 'shoes', 'size-40']);
    });

    it('finds a seller by @username', () => {
      expect(searchWords('@abebe_shop')).toEqual(['abebe_shop']);
    });

    it('keeps Amharic as it is, split at its own punctuation too', () => {
      expect(searchWords('ጫማ ቀይ')).toEqual(['ጫማ', 'ቀይ']);
      expect(searchWords('ጫማ፣ቀሚስ።ቦርሳ፡ሰዓት')).toEqual(['ጫማ', 'ቀሚስ', 'ቦርሳ', 'ሰዓት']);
    });

    it('takes at most six words and nothing for an empty search', () => {
      expect(searchWords('a b c d e f g h')).toHaveLength(6);
      expect(searchWords(undefined)).toEqual([]);
      expect(searchWords('  ,, ')).toEqual([]);
    });
  });

  it('takes LIKE wildcards literally', () => {
    expect(likeContains('50%_off')).toBe('%50\\%\\_off%');
    expect(likeStartsWith('a\\b')).toBe('a\\\\b%');
  });

  it('compares words of three letters or more by trigrams, counting letters not bytes', () => {
    expect(fuzzyWord('ab')).toBe(false);
    expect(fuzzyWord('abc')).toBe(true);
    expect(fuzzyWord('ጫማ')).toBe(false);
    expect(fuzzyWord('ጫማዎች')).toBe(true);
  });

  describe('search cursor', () => {
    it('round-trips an offset', () => {
      expect(decodeOffset(encodeOffset(40))).toBe(40);
    });

    it('starts over for a missing or foreign cursor, and stops at the cap', () => {
      expect(decodeOffset(undefined)).toBe(0);
      expect(decodeOffset('not-a-cursor')).toBe(0);
      expect(decodeOffset(Buffer.from('{"o":-5}').toString('base64url'))).toBe(0);
      expect(decodeOffset(encodeOffset(99_999))).toBe(SEARCH_MAX_OFFSET);
    });
  });

  describe('feed cursor', () => {
    const id = '0193a4b2-7c1d-7e2f-8a3b-4c5d6e7f8091';

    it('round-trips the phase and position', () => {
      expect(decodeFeedCursor(encodeFeedCursor({ phase: 'rest', before: id }))).toEqual({
        phase: 'rest',
        before: id,
      });
      expect(decodeFeedCursor(encodeFeedCursor({ phase: 'rest' }))).toEqual({ phase: 'rest' });
    });

    it('starts from the top for a missing or foreign cursor, never trusting the id', () => {
      expect(decodeFeedCursor(undefined)).toEqual({ phase: 'live' });
      expect(decodeFeedCursor('###')).toEqual({ phase: 'live' });
      const bad = Buffer.from(JSON.stringify({ p: 'rest', b: "x' OR 1=1" })).toString('base64url');
      expect(decodeFeedCursor(bad)).toEqual({ phase: 'rest' });
    });
  });

  describe('limitRuns', () => {
    const seller = (item: string) => item[0];

    it('allows two of a seller in a row, then puts someone else between', () => {
      expect(limitRuns(['a1', 'a2', 'a3', 'b1', 'a4'], seller)).toEqual([
        'a1',
        'a2',
        'b1',
        'a3',
        'a4',
      ]);
    });

    it('keeps the order when nothing runs long', () => {
      expect(limitRuns(['a1', 'b1', 'a2', 'a3', 'c1'], seller)).toEqual([
        'a1',
        'b1',
        'a2',
        'a3',
        'c1',
      ]);
    });

    it('drops nothing when one seller is all that is left', () => {
      expect(limitRuns(['a1', 'a2', 'a3', 'a4'], seller)).toEqual(['a1', 'a2', 'a3', 'a4']);
    });
  });

  describe('refreshSearchText', () => {
    it('rebuilds one product, or all of a seller', async () => {
      const db = { $executeRaw: jest.fn().mockResolvedValue(1) };
      await refreshSearchText(db as never, { productId: 'p1' });
      await refreshSearchText(db as never, { sellerId: 's1' });
      const [productSql, ...productValues] = db.$executeRaw.mock.calls[0];
      expect(productSql.join('?')).toContain('UPDATE "products" p');
      expect(JSON.stringify(productValues)).toContain('p1');
      expect(JSON.stringify(db.$executeRaw.mock.calls[1].slice(1))).toContain('s1');
    });
  });
});
