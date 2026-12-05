import test from 'node:test';
import assert from 'node:assert/strict';
import { reportTitle } from '../src/lib/report-title.js';

const mri = { modality_code: 'MR', modality_name: 'Magnetic Resonance' };

test('report titles place modality before the saved contrast description', () => {
	for (const contrast of ['without contrast', 'with contrast', 'with & without contrast', 'with and without contrast'])
		assert.equal(reportTitle({ ...mri, exam_type_name: `Brain ${contrast}` }), `Brain MRI ${contrast}`);
	assert.equal(reportTitle({ modality_code: 'CT', modality_name: 'Computed Tomography', exam_type_name: 'Chest without contrast' }), 'Chest CT without contrast');
});

test('saved side details prefix titles without inventing laterality or contrast', () => {
	assert.equal(reportTitle({ ...mri, exam_type_name: 'Hand', exam_details: 'left' }), 'Left Hand MRI');
	assert.equal(reportTitle({ ...mri, exam_type_name: 'Knee without contrast', exam_details: 'RIGHT' }), 'Right Knee MRI without contrast');
	assert.equal(reportTitle({ ...mri, exam_type_name: 'Hand', exam_details: 'bilateral' }), 'Bilateral Hand MRI');
	assert.equal(reportTitle({ ...mri, exam_type_name: 'Left Hand', exam_details: 'Left' }), 'Left Hand MRI');
	assert.equal(reportTitle({ ...mri, exam_type_name: 'Hand' }), 'Hand MRI');
});

test('titles preserve additional details, normalise spacing and do not mutate recordings', () => {
	const recording = { ...mri, exam_type_name: '  Brain  without contrast ', exam_details: ' postoperative  follow-up ' };
	const saved = { ...recording };
	assert.equal(reportTitle(recording), 'Brain MRI without contrast (postoperative follow-up)');
	assert.deepEqual(recording, saved);
});

test('examinations that already name their modality do not repeat it', () => {
	assert.equal(reportTitle({ ...mri, exam_type_name: 'Cardiac MRI without contrast' }), 'Cardiac MRI without contrast');
	assert.equal(reportTitle({ ...mri, exam_type_name: 'Brain MRA with contrast' }), 'Brain MRA with contrast');
	assert.equal(reportTitle({ modality_code: 'CT', exam_type_name: 'Brain CTA with contrast' }), 'Brain CTA with contrast');
	assert.equal(reportTitle({ modality_code: 'US', exam_type_name: 'Thyroid Ultrasound' }), 'Thyroid Ultrasound');
});

test('unknown and legacy selections use saved labels rather than guessing an examination', () => {
	assert.equal(reportTitle({ modality_code: 'XR', exam_type_name: 'Hand', exam_details: 'Left' }), 'Left Hand X-ray');
	assert.equal(reportTitle({ modality_code: 'CUSTOM', modality_name: 'Custom modality', exam_type_name: 'Brain' }), 'Brain Custom modality');
	assert.equal(reportTitle({ modality_code: 'MR', exam_type_code: 'BRAIN' }), 'BRAIN MRI');
	assert.equal(reportTitle({}), 'Radiology report');
	assert.equal(reportTitle(null), 'Radiology report');
});

test('ultrasound titles omit routine non-contrast wording but preserve contrast-enhanced examinations', () => {
	const ultrasound = { modality_code: 'US', modality_name: 'Ultrasound' };
	for (const name of ['Thyroid without contrast', 'Thyroid (without contrast)', 'Thyroid Ultrasound without contrast'])
		assert.equal(reportTitle({ ...ultrasound, exam_type_name: name, exam_details: 'left' }), 'Left Thyroid Ultrasound');
	assert.equal(reportTitle({ modality_name: 'Ultrasound', exam_type_name: 'Thyroid without contrast' }), 'Thyroid Ultrasound');
	assert.equal(reportTitle({ ...ultrasound, exam_type_name: 'Thyroid', exam_details: 'without contrast' }), 'Thyroid Ultrasound');
	assert.equal(reportTitle({ ...ultrasound, exam_type_name: 'Thyroid', exam_details: 'right; without contrast' }), 'Right Thyroid Ultrasound');
	for (const contrast of ['with contrast', 'with and without contrast'])
		assert.equal(reportTitle({ ...ultrasound, exam_type_name: `Liver ${contrast}` }), `Liver Ultrasound ${contrast}`);
	assert.equal(reportTitle({ ...ultrasound, exam_types: [{ name: 'Thyroid without contrast' }, { name: 'Liver with contrast' }] }), 'Thyroid Ultrasound + Liver Ultrasound with contrast');
});

test('titles remove unspecified examination placeholders without changing clinical instructions or saved labels', () => {
	const recording = { ...mri, exam_type_name: 'Brain without contrast (unspecific)', exam_details: 'left; contrast not specified' };
	assert.equal(reportTitle(recording), 'Left Brain MRI without contrast');
	assert.equal(recording.exam_type_name, 'Brain without contrast (unspecific)');
	for (const suffix of ['UNSPEC', '(unspecified contrast)', 'NOS', 'contrast not specified'])
		assert.equal(reportTitle({ ...mri, exam_type_name: `Brain ${suffix}`, exam_details: 'unspecified' }), 'Brain MRI');
	assert.equal(reportTitle({ ...mri, exam_type_code: 'BRAIN_UNSPEC_UNSPECIFIC' }), 'BRAIN MRI');
	assert.equal(reportTitle({ ...mri, exam_type_name: 'Brain', exam_details: 'Follow up nonspecific findings' }), 'Brain MRI (Follow up nonspecific findings)');
});

test('a single explicit examination uses its own details instead of the legacy shared field', () => {
	const recording = { ...mri, exam_details: 'left', exam_types: [{ id: 3, name: 'Hand with contrast', exam_details: '' }] };
	assert.equal(reportTitle(recording), 'Hand MRI with contrast');
	assert.equal(reportTitle({ ...recording, exam_types: [{ ...recording.exam_types[0], exam_details: 'right' }] }), 'Right Hand MRI with contrast');
});

test('combined titles preserve examination order, individual contrast and shared details', () => {
	const recording = { ...mri, exam_details: 'Right', exam_types: [
		{ id: 2, name: 'Hand with contrast' }, { id: 1, name: 'Knee without contrast' }
	] };
	assert.equal(reportTitle(recording), 'Right Hand MRI with contrast + Right Knee MRI without contrast');
	assert.equal(reportTitle({ ...recording, exam_types: [...recording.exam_types].reverse() }), 'Right Knee MRI without contrast + Right Hand MRI with contrast');
	assert.equal(reportTitle({ ...recording, exam_details: 'follow-up' }), 'Hand MRI with contrast (follow-up) + Knee MRI without contrast (follow-up)');
});
