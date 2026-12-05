const unspecifiedSuffix = /(?:^|[\s_,;:-]+|\s*\()(?:\(\s*)?(?:(?:contrast|laterality|side)\s*(?::\s*)?)?(?:unspecified|unspecific|unspec|unsp|not[\s_]+specified|not[\s_]+stated|unknown|n\/a|nos)(?:[\s_]+contrast)?\s*\)?\.?$/i;

export function cleanExaminationMetadata(value) {
	let result = String(value ?? '').trim();
	let previous;
	do {
		previous = result;
		result = result.replace(unspecifiedSuffix, '').trim();
	} while (result !== previous);
	return result;
}
