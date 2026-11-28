export interface CountNoun {
  singular: string;
  plural: string;
}

export function countNoun(value: number, noun: CountNoun): string {
  return value === 1 ? noun.singular : noun.plural;
}
