export type Spec = {
  // Facets
  facetProblem: Record<never, never>;
  facetModel: Record<never, never>;
  facetData: Record<never, never>;
  facetExperiment: Record<never, never>;
  facetFormula: Record<never, never>;
  facetFinding: Record<never, never>;

  // Signal kinds
  signalSaveReason: Record<never, never>;
  signalSavePaper: Record<never, never>;
  signalDismissPaper: Record<never, never>;
  signalDeskCollect: Record<never, never>;
  signalManualBoost: Record<never, never>;
  signalManualMute: Record<never, never>;
  signalFigureZoom: Record<never, never>;
  signalFormulaRevisit: Record<never, never>;
  signalPassageSelect: Record<never, never>;
  signalViewDwell: Record<never, never>;

  // Strength labels
  strengthExplicit: Record<never, never>;
  strengthWeak: Record<never, never>;
  strengthMixed: Record<never, never>;

  // Override badges
  overridePin: Record<never, never>;
  overrideBoost: Record<never, never>;
  overrideWeaken: Record<never, never>;
  overrideMute: Record<never, never>;

  // Reason picker
  reasonPickerTitle: Record<never, never>;
  reasonPickerHint: Record<never, never>;
  reasonConceptPlaceholder: Record<never, never>;
  reasonAddConceptBtn: Record<never, never>;
  reasonSaveBtn: Record<never, never>;
  reasonClearBtn: Record<never, never>;
  reasonSavedToast: Record<never, never>;
  reasonClearedToast: Record<never, never>;
  reasonFailedToast: Record<never, never>;
  reasonPausedNotice: Record<never, never>;
  reasonTempNotice: Record<never, never>;
  reasonSelectedCount: { count: number };

  // Explanation card / badge
  explainLabel: Record<never, never>;
  explainWhyBtn: Record<never, never>;
  explainColdStartBadge: Record<never, never>;
  explainPausedBadge: Record<never, never>;
  explainCrossDisciplineBadge: Record<never, never>;
  explainMatchedTerms: { terms: string };
  explainSourceHeading: Record<never, never>;
  explainActionMute: Record<never, never>;
  explainActionWeaken: Record<never, never>;
  explainActionSwitchFacet: Record<never, never>;
  explainActionRemove: Record<never, never>;
  explainManageLink: Record<never, never>;
  explainMutedToast: Record<never, never>;
  explainCorrectedToast: Record<never, never>;
  explainRemovedToast: Record<never, never>;
  explainActionFailedToast: Record<never, never>;
  explainNoDetails: Record<never, never>;
  explainDeltaLabel: { delta: string };
  explainPageRef: { page: number };

  // Triage bar
  triageBarAria: Record<never, never>;
  triageReasonBtn: Record<never, never>;
  triageReasonActiveBtn: { count: number };
  triagePauseBtn: Record<never, never>;
  triageResumeBtn: Record<never, never>;
  triageManageBtn: Record<never, never>;
  triagePausedBanner: Record<never, never>;
  triagePausedToast: Record<never, never>;
  triageResumedToast: Record<never, never>;
  triageToggleFailedToast: Record<never, never>;

  // Control center
  centerSectionAria: Record<never, never>;
  centerTitle: Record<never, never>;
  centerDesc: Record<never, never>;
  centerLearningActive: Record<never, never>;
  centerLearningPaused: Record<never, never>;
  centerPauseSwitchLabel: Record<never, never>;
  centerPauseNote: Record<never, never>;
  centerPrivacyNote: Record<never, never>;
  centerAddBtn: Record<never, never>;
  centerAddFacetLabel: Record<never, never>;
  centerAddActionLabel: Record<never, never>;
  centerAddConceptLabel: Record<never, never>;
  centerAddConceptPlaceholder: Record<never, never>;
  centerAddSubmit: Record<never, never>;
  centerCancel: Record<never, never>;
  centerAddedToast: Record<never, never>;
  centerAddFailedToast: Record<never, never>;
  centerFilterAll: Record<never, never>;
  centerFilterExplicit: Record<never, never>;
  centerFilterWeak: Record<never, never>;
  centerStatSignals: { total: number; explicit: number; weak: number };
  centerStatEntries: { active: number; muted: number };
  centerEmptyAll: Record<never, never>;
  centerEmptyFiltered: Record<never, never>;
  centerSourcesToggle: { count: number };
  centerDecayLabel: { percent: number };
  centerRepeatLabel: { count: number };
  centerWeightLabel: { weight: string };
  centerPinBtn: Record<never, never>;
  centerUnpinBtn: Record<never, never>;
  centerMuteBtn: Record<never, never>;
  centerUnmuteBtn: Record<never, never>;
  centerEditBtn: Record<never, never>;
  centerSaveEditBtn: Record<never, never>;
  centerRemoveBtn: Record<never, never>;
  centerRemoveSignalAria: Record<never, never>;
  centerUndoBtn: Record<never, never>;
  centerUndoMessage: { label: string };
  centerRestoredToast: Record<never, never>;
  centerRestoreExpiredToast: Record<never, never>;
  centerClearWeakBtn: Record<never, never>;
  centerClearAllBtn: Record<never, never>;
  centerConfirmClearAll: Record<never, never>;
  centerClearedWeakToast: { count: number };
  centerClearedAllToast: Record<never, never>;
  centerDirectionsBannerText: Record<never, never>;
  centerDirectionsBannerLink: Record<never, never>;
  centerPureFacetLabel: Record<never, never>;
};
