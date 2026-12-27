"use client";

import { useContext, useMemo } from "react";
import { createT } from "../core/translate";
import type { Translator } from "../core/types";
import type { Namespace, Specs } from "../registry";
import { MessagesContext, useLocale } from "./provider";

export function useT<N extends Namespace>(ns: N): Translator<Specs[N]> {
  const { locale } = useLocale();
  const pack = useContext(MessagesContext)[ns];
  return useMemo(() => {
    if (!pack || pack.locale !== locale)
      throw Error("Missing locale scope: " + ns);
    return createT<Specs[N]>(locale, pack.messages);
  }, [locale, ns, pack]);
}
