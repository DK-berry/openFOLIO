import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LocaleContext, MessagesContext } from "@/i18n/client/provider";
import type { Locale } from "@/i18n/core/locale";
import type { Namespace, Pack } from "@/i18n/registry";
import coreZh from "@/i18n/messages/core/zh-CN";
import coreEn from "@/i18n/messages/core/en-US";
import shellZh from "@/i18n/messages/shell/zh-CN";
import shellEn from "@/i18n/messages/shell/en-US";
import errorsZh from "@/i18n/messages/errors/zh-CN";
import errorsEn from "@/i18n/messages/errors/en-US";
import deskZh from "@/i18n/messages/desk/zh-CN";
import deskEn from "@/i18n/messages/desk/en-US";
import audienceZh from "@/i18n/messages/audience/zh-CN";
import audienceEn from "@/i18n/messages/audience/en-US";
import tasksZh from "@/i18n/messages/tasks/zh-CN";
import tasksEn from "@/i18n/messages/tasks/en-US";
import syncZh from "@/i18n/messages/sync/zh-CN";
import syncEn from "@/i18n/messages/sync/en-US";
import updateZh from "@/i18n/messages/update/zh-CN";
import updateEn from "@/i18n/messages/update/en-US";
import onboardingZh from "@/i18n/messages/onboarding/zh-CN";
import onboardingEn from "@/i18n/messages/onboarding/en-US";
import stewardZh from "@/i18n/messages/steward/zh-CN";
import stewardEn from "@/i18n/messages/steward/en-US";
import workZh from "@/i18n/messages/work/zh-CN";
import workEn from "@/i18n/messages/work/en-US";
import backfillZh from "@/i18n/messages/backfill/zh-CN";
import backfillEn from "@/i18n/messages/backfill/en-US";
import galleryZh from "@/i18n/messages/gallery/zh-CN";
import galleryEn from "@/i18n/messages/gallery/en-US";
import libraryZh from "@/i18n/messages/library/zh-CN";
import libraryEn from "@/i18n/messages/library/en-US";
import memoryZh from "@/i18n/messages/memory/zh-CN";
import memoryEn from "@/i18n/messages/memory/en-US";
import pulseZh from "@/i18n/messages/pulse/zh-CN";
import pulseEn from "@/i18n/messages/pulse/en-US";
import readerZh from "@/i18n/messages/reader/zh-CN";
import readerEn from "@/i18n/messages/reader/en-US";
import scholarsZh from "@/i18n/messages/scholars/zh-CN";
import scholarsEn from "@/i18n/messages/scholars/en-US";
import settingsZh from "@/i18n/messages/settings/zh-CN";
import settingsEn from "@/i18n/messages/settings/en-US";
import trackingZh from "@/i18n/messages/tracking/zh-CN";
import trackingEn from "@/i18n/messages/tracking/en-US";
import triageZh from "@/i18n/messages/triage/zh-CN";
import triageEn from "@/i18n/messages/triage/en-US";
import venuesZh from "@/i18n/messages/venues/zh-CN";
import venuesEn from "@/i18n/messages/venues/en-US";

type Store = { [N in Namespace]?: Pack<N> };

function makeStore(locale: Locale): Store {
  const en = locale === "en-US";
  return {
    core: { ns: "core", locale, messages: en ? coreEn : coreZh },
    shell: { ns: "shell", locale, messages: en ? shellEn : shellZh },
    errors: { ns: "errors", locale, messages: en ? errorsEn : errorsZh },
    desk: { ns: "desk", locale, messages: en ? deskEn : deskZh },
    audience: { ns: "audience", locale, messages: en ? audienceEn : audienceZh },
    tasks: { ns: "tasks", locale, messages: en ? tasksEn : tasksZh },
    sync: { ns: "sync", locale, messages: en ? syncEn : syncZh },
    update: { ns: "update", locale, messages: en ? updateEn : updateZh },
    onboarding: {
      ns: "onboarding",
      locale,
      messages: en ? onboardingEn : onboardingZh,
    },
    steward: { ns: "steward", locale, messages: en ? stewardEn : stewardZh },
    work: { ns: "work", locale, messages: en ? workEn : workZh },
    backfill: { ns: "backfill", locale, messages: en ? backfillEn : backfillZh },
    gallery: { ns: "gallery", locale, messages: en ? galleryEn : galleryZh },
    library: { ns: "library", locale, messages: en ? libraryEn : libraryZh },
    memory: { ns: "memory", locale, messages: en ? memoryEn : memoryZh },
    pulse: { ns: "pulse", locale, messages: en ? pulseEn : pulseZh },
    reader: { ns: "reader", locale, messages: en ? readerEn : readerZh },
    scholars: { ns: "scholars", locale, messages: en ? scholarsEn : scholarsZh },
    settings: { ns: "settings", locale, messages: en ? settingsEn : settingsZh },
    tracking: { ns: "tracking", locale, messages: en ? trackingEn : trackingZh },
    triage: { ns: "triage", locale, messages: en ? triageEn : triageZh },
    venues: { ns: "venues", locale, messages: en ? venuesEn : venuesZh },
  };
}

export function renderLocalized(children: ReactNode, locale: Locale = "zh-CN") {
  const value = {
    locale,
    preference: locale,
    nowMs: 0,
    saving: false,
    savePreference: async () => ({ locale, preference: locale }),
  };
  return renderToStaticMarkup(
    createElement(
      LocaleContext.Provider,
      { value },
      createElement(
        MessagesContext.Provider,
        { value: makeStore(locale) },
        children,
      ),
    ),
  );
}
