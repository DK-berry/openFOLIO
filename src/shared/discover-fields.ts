// Only infer a possible change of field from non-overlapping subject
// vocabulary. Show the literal cue. Unknown subjects carry no field label.
const fields = [
  /earthquakes?|seismic|tectonic|地震|地质/i,
  /climate|rainfall|meteorolog\w*|气象|气候/i,
  /patients?|clinical|medical|health[- ]?care|医学|诊疗/i,
  /market[s]?|economic\w*|financial|金融|经济/i,
  /language|translation|linguistic\w*|语言|翻译/i,
  /ecolog\w*|species|biodiversity|生态|物种/i,
  /astronom\w*|galax\w*|stellar|天文|星系/i,
  /traffic|transportation|vehicle\w*|交通|运输/i,
  /images?|computer vision|photograph\w*|图像|视觉/i,
  /electricity|power grid|renewable|电力|能源/i,
];

export function fieldCues(text: string) {
  return fields.flatMap((pattern) => text.match(pattern)?.[0] ?? []);
}

export function otherField(source: string[], target: string) {
  const known = fields.filter((pattern) => source.some((word) => pattern.test(word)));
  if (!known.length || known.some((pattern) => pattern.test(target))) return;
  return fieldCues(target)[0];
}
