import { compareProbabilityDistributions, firstTokenProbabilityDistribution } from '../../src/utils/loraProbabilityProbe';

const payload = () => [{ content: 'selected', probs: Array.from({ length: 10 }, (_, index) => ({ tok_id: index, tok_str: `token-${index}`, prob: 0.01 * (index + 1) })) }];
describe('LoRA controlled first-token probability comparison', () => {
  it('compares token identity, never rank ordering', () => {
    const left = firstTokenProbabilityDistribution(payload());
    const right = firstTokenProbabilityDistribution([{ ...payload()[0], probs: payload()[0].probs.reverse() }]);
    expect(compareProbabilityDistributions(left, right)).toEqual({ sharedTokens: 10, maxDelta: 0 });
    right.set(1, 0.05);
    expect(compareProbabilityDistributions(left, right).maxDelta).toBeCloseTo(0.03);
  });
  it('distinguishes equal rendered strings by vocabulary ID and does not invent probabilities for missing tokens', () => {
    const value = payload(); value[0].probs[1].tok_str = 'token-0';
    const result = firstTokenProbabilityDistribution(value);
    expect(result.get(0)).toBeCloseTo(0.01);
    expect(result.get(1)).toBeCloseTo(0.02);
    expect(result.size).toBe(10);
    const right = new Map(result); right.delete(0); right.set(20, 0.5);
    expect(compareProbabilityDistributions(result, right)).toEqual({ sharedTokens: 9, maxDelta: 0 });
    value[0].probs[1].tok_id = 0;
    expect(() => firstTokenProbabilityDistribution(value)).toThrow('probabilities_invalid');
  });
  it('does not call seven changed top-n tokens restored just because three unchanged tokens overlap', () => {
    const baseline = firstTokenProbabilityDistribution(payload());
    const changed = new Map([...baseline].map(([token, probability], index) => [index < 3 ? token : token + 100, probability]));
    expect(compareProbabilityDistributions(baseline, changed)).toEqual({ sharedTokens: 3, maxDelta: 0 });
    expect(() => compareProbabilityDistributions(baseline, changed, { requireSameSupport: true })).toThrow('probability_support_mismatch');
  });
  it('requires complete support for baseline and restore while ignoring rank order', () => {
    const baseline = firstTokenProbabilityDistribution(payload());
    const reordered = new Map([...baseline].reverse());
    expect(compareProbabilityDistributions(baseline, reordered, { requireSameSupport: true })).toEqual({ sharedTokens: 10, maxDelta: 0, supportMatched: true });
    reordered.set(1, 0.05);
    expect(compareProbabilityDistributions(baseline, reordered, { requireSameSupport: true }).maxDelta).toBeCloseTo(0.03);
    reordered.delete(0);
    expect(() => compareProbabilityDistributions(baseline, reordered, { requireSameSupport: true })).toThrow('probability_support_mismatch');
  });
  it('requires enough shared tokens to draw a conclusion', () => {
    expect(() => compareProbabilityDistributions(new Map([[3, 0.1], [4, 0.2]]), new Map([[3, 0.3], [4, 0.2]]))).toThrow(/overlap/);
  });
  it('rejects missing, non-finite, negative, incomplete or impossible distributions', () => {
    expect(() => firstTokenProbabilityDistribution(undefined)).toThrow();
    const short = payload(); short[0].probs.pop();
    expect(() => firstTokenProbabilityDistribution(short)).toThrow();
    for (const probability of [NaN, Infinity, -0.1, 1.1, 0.9]) {
      const value = payload(); value[0].probs[0].prob = probability;
      expect(() => firstTokenProbabilityDistribution(value)).toThrow();
    }
  });
});
