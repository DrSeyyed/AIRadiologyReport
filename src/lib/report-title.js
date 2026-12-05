import { recordingExaminations } from './recording-examinations.js';
import { cleanExaminationMetadata } from './examination-metadata.js';

const contrastSuffix = /(?:^|\s+)(?:\(\s*)?(with\s*(?:&|and)\s*without contrast|without contrast|with contrast)\s*\)?$/i;

function clean(value) {
	return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function reportTitle(recording) {
	const examinations = recordingExaminations(recording);
	if (examinations.length) return examinations.map((exam) => singleReportTitle({
		...recording, exam_type_name: exam.name, exam_type_code: exam.code, exam_details: exam.exam_details
	})).join(' + ');
	return singleReportTitle(recording);
}

function singleReportTitle(recording) {
	const code = clean(recording?.modality_code).toUpperCase();
	const modality = { MR: 'MRI', MRI: 'MRI', CT: 'CT', US: 'Ultrasound', XR: 'X-ray' }[code]
		|| clean(recording?.modality_name) || code;
	const ultrasound = code === 'US' || /^ultrasound$/i.test(modality);
	const examination = cleanExaminationMetadata(clean(recording?.exam_type_name)) || cleanExaminationMetadata(clean(recording?.exam_type_code));
	let details = cleanExaminationMetadata(clean(recording?.exam_details));
	const detailContrast = ultrasound ? details.match(contrastSuffix) : null;
	if (/^without\s+contrast$/i.test(detailContrast?.[1] || ''))
		details = details.slice(0, detailContrast.index).replace(/[ ,;:-]+$/, '').trim();
	const contrast = examination.match(contrastSuffix);
	const bodyPart = contrast ? examination.slice(0, contrast.index).trim() : examination;
	const contrastLabel = ultrasound && /^without\s+contrast$/i.test(contrast?.[1] || '') ? '' : contrast?.[1];
	const modalityPattern = modality.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const hasModality = modality && new RegExp(`\\b${modalityPattern}\\b`, 'i').test(bodyPart);
	const specialisedModality = (modality === 'MRI' && /\b(?:MRA|MRV|fMRI)\b/i.test(bodyPart))
		|| (modality === 'CT' && /\b(?:CTA|CTV)\b/i.test(bodyPart));
	let title = [bodyPart, hasModality || specialisedModality ? '' : modality, contrastLabel].filter(Boolean).join(' ');
	if (/^(left|right|bilateral)$/i.test(details)) {
		if (!new RegExp(`^${details}\\b`, 'i').test(title))
			title = `${details[0].toUpperCase()}${details.slice(1).toLowerCase()} ${title}`.trim();
	} else if (details) {
		title = title ? `${title} (${details})` : details;
	}
	return title || 'Radiology report';
}
