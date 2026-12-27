type Fields = Record<string, string | number>;
export type Shape = Record<string, Fields>;
type Forms = Readonly<{ one: string; other: string }>;
export type Catalog<S extends Shape> = {
  readonly [K in keyof S]: S[K] extends { count: number } ? Forms : string;
};
type Vars<T extends string> = T extends `${string}{${infer K}}${infer Tail}`
  ? K | Vars<Tail>
  : never;
type Equal<A, B> = [A, B] extends [B, A] ? true : false;
type Good<F, V> = V extends string
  ? string extends V
    ? false
    : Equal<keyof F, Vars<V>>
  : V extends Forms
    ? Equal<keyof V, keyof Forms> extends true
      ? false extends Good<F, V["one"]> | Good<F, V["other"]>
        ? false
        : true
      : false
    : false;
export type Exact<S extends Shape, D extends Catalog<S>> =
  Equal<keyof S, keyof D> extends true
    ? false extends { [K in keyof S]: Good<S[K], D[K]> }[keyof S]
      ? false
      : true
    : false;
export type Assert<T extends true> = T;
type StaticKeys<S extends Shape> = {
  [K in keyof S]: keyof S[K] extends never ? K : never;
}[keyof S];
export type Translator<S extends Shape> = (
  ...call:
    | [key: StaticKeys<S>]
    | {
        [K in keyof S]: keyof S[K] extends never
          ? never
          : [key: K, params: S[K]];
      }[keyof S]
) => string;
