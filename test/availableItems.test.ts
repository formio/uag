import { expect } from 'chai';
// Loaded first: it and the mock project import each other.
import './agent/fixtures';
import { AuthRequest } from '@formio/appserver';
import { submissionUpdate } from '../src/tools/submissionUpdate';
import { UAGFormInterface } from '../src/UAGFormInterface';
import { MockProjectInterface } from './tools/mock';
import { ADMIN_KEY, start, Started } from './characterization/harness';

/**
 * Selects and radios hold to their options, as the agent is told: a select with
 * static values, a custom select and a radio refuse a value outside them, whether
 * or not the form sets `validate.onlyAvailableItems`. Only the values a request
 * sets or changes are checked, so a record whose saved value has since left the
 * options can still be updated. Selects fed by a URL or a resource are not
 * checked: their options are not on the server.
 */
const auth: any = { formPermissions: () => ({ create: true, read: true, update: true }) };

const SIZES = [{ label: 'Small', value: 's' }, { label: 'Medium', value: 'm' }];
const components = [
    { type: 'select', key: 'size', label: 'Size', input: true, dataSrc: 'values', data: { values: SIZES } },
    { type: 'select', key: 'sizes', label: 'Sizes', input: true, dataSrc: 'values', multiple: true, data: { values: SIZES } },
    { type: 'radio', key: 'fit', label: 'Fit', input: true, values: [{ label: 'Slim', value: 'slim' }, { label: 'Loose', value: 'loose' }] },
    { type: 'radio', key: 'count', label: 'Count', input: true, values: [{ label: 'One', value: '1' }, { label: 'Two', value: '2' }] },
    { type: 'select', key: 'checkedSize', label: 'Checked size', input: true, dataSrc: 'values', data: { values: SIZES }, validate: { onlyAvailableItems: true } },
    {
        type: 'select', key: 'color', label: 'Color', input: true, dataSrc: 'custom',
        data: { custom: "values = [{label: 'Red', value: 'red'}, {label: 'Blue', value: 'blue'}]" }
    },
    { type: 'select', key: 'city', label: 'City', input: true, dataSrc: 'url', data: { url: 'https://example.com/cities' }, valueProperty: 'id' },
    { type: 'select', key: 'owner', label: 'Owner', input: true, dataSrc: 'resource', data: { resource: 'users' }, valueProperty: 'data.email' },
    { type: 'select', key: 'shade', label: 'Shade', input: true, dataSrc: 'json', data: { json: [{ label: 'Dark', value: 'dark' }] }, valueProperty: 'value' },
    { type: 'checkbox', key: 'gift', label: 'Gift', input: true },
    {
        type: 'radio', key: 'wrap', label: 'Wrap', input: true, values: [{ label: 'Paper', value: 'paper' }],
        conditional: { show: true, when: 'gift', eq: 'true' }
    },
    { type: 'textfield', key: 'note', label: 'Note', input: true }
];
const shirt = { title: 'Shirt', name: 'shirt', path: 'shirt', type: 'form', tags: ['uag'], components };

/** A record saved when its size, sizes, fit and color were still options. */
const stored = () => ({
    _id: 'sub1', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z',
    data: { size: 'xl', sizes: ['s', 'xl'], fit: 'tight', color: { label: 'Green', value: 'green' }, note: 'first' }
});

function form() {
    return new MockProjectInterface({ shirt }, { shirt: [stored()] }).forms.shirt as UAGFormInterface;
}

async function errorsOf(data: Record<string, any>) {
    const shirtForm = form();
    return (await shirtForm.validateData(shirtForm.convertToSubmission(data), auth)).map((error) => error.path);
}

/** The paths refused when a submission is saved: an update when it has the stored record's `_id`. */
async function refusedOnSave(submission: Record<string, any>) {
    const scope = await form().preSave(submission as any, auth);
    return scope.errors.map((error: any) => error.context?.path);
}

describe('Select and radio values held to their options', function () {
    this.timeout(15000);

    describe('a value the request sets', () => {
        it('is refused for a select with static values when it is not one of them', async () => {
            expect(await errorsOf({ size: 'xl' })).to.deep.equal(['size']);
            expect(await errorsOf({ size: 's' })).to.deep.equal([]);
        });

        it('is refused for a radio when it is not one of its values', async () => {
            expect(await errorsOf({ fit: 'tight' })).to.deep.equal(['fit']);
            expect(await errorsOf({ fit: 'slim' })).to.deep.equal([]);
        });

        it('is compared as Form.io normalizes it, so a radio\'s "1" matches its option "1"', async () => {
            expect(await errorsOf({ count: '1' })).to.deep.equal([]);
            expect(await errorsOf({ count: '3' })).to.deep.equal(['count']);
        });

        it('is checked value by value for a multiple select', async () => {
            expect(await errorsOf({ sizes: ['s', 'm'] })).to.deep.equal([]);
            expect(await errorsOf({ sizes: ['s', 'xl'] })).to.deep.equal(['sizes']);
        });

        it('is refused once when the form also sets onlyAvailableItems', async () => {
            expect(await errorsOf({ checkedSize: 'xl' })).to.deep.equal(['checkedSize']);
        });

        it('is refused for a custom select', async () => {
            expect(await errorsOf({ color: 'green' })).to.deep.equal(['color']);
        });

        it('is not checked for a select fed by a URL, a resource or JSON', async () => {
            expect(await errorsOf({ city: 'nowhere', owner: 'nobody@example.com', shade: 'light' })).to.deep.equal([]);
        });

        it('is not checked for a field its conditions hide', async () => {
            expect(await errorsOf({ gift: false, wrap: 'foil' })).to.deep.equal([]);
            expect(await errorsOf({ gift: true, wrap: 'foil' })).to.deep.equal(['wrap']);
        });

        it('is refused when a new submission is saved', async () => {
            expect(await refusedOnSave({ data: { size: 'xl', fit: 'tight' } })).to.deep.equal(['size', 'fit']);
        });
    });

    describe('an update', () => {
        it('saves a record whose stored values have left the options when it leaves them as they are', async () => {
            const record = stored();
            expect(await refusedOnSave({ ...record, data: { ...record.data, note: 'second' } })).to.deep.equal([]);
        });

        it('refuses a value it changes to one outside the options', async () => {
            const record = stored();
            expect(await refusedOnSave({ ...record, data: { ...record.data, size: 'xxl', fit: 'baggy', color: 'green' } })).to.deep.equal(['size', 'fit', 'color']);
        });

        it('accepts a value it changes to one of the options', async () => {
            const record = stored();
            expect(await refusedOnSave({ ...record, data: { ...record.data, size: 'm', color: 'red' } })).to.deep.equal([]);
        });

        it('checks only the values it adds to a multiple select', async () => {
            const record = stored();
            expect(await refusedOnSave({ ...record, data: { ...record.data, sizes: ['s', 'xl', 'm'] } })).to.deep.equal([]);
            expect(await refusedOnSave({ ...record, data: { ...record.data, sizes: ['s', 'xl', 'xxl'] } })).to.deep.equal(['sizes']);
        });
    });

    describe('through the UAG\'s routes and tools', () => {
        let started: Started;
        before(async () => { started = await start({ forms: { shirt } }); });
        after(async () => { await started?.stop(); });

        /** A record in Form.io saved when its size was still an option. */
        function seed() {
            const id = started.formio.id();
            const formId = started.formio.formIds.shirt;
            started.formio.submissions[id] = { ...stored(), _id: id, form: formId, data: { size: 'xl', note: 'first' } };
            return id;
        }

        it('refuses a new submission with a value outside the options', async () => {
            const res = await started.request().post('/shirt/submission').set('x-admin-key', ADMIN_KEY).send({ data: { size: 'xl' } });
            expect(res.status).to.equal(400);
            expect(res.body.details.map((detail: any) => detail.context?.path)).to.deep.equal(['size']);
        });

        it('updates a record that keeps a value no longer an option, and refuses changing it to another', async () => {
            const id = seed();
            const kept = await started.request().put(`/shirt/submission/${id}`).set('x-admin-key', ADMIN_KEY).send({ data: { size: 'xl', note: 'second' } });
            expect(kept.status).to.equal(200);
            expect(started.formio.submissions[id].data).to.include({ size: 'xl', note: 'second' });
            const changed = await started.request().put(`/shirt/submission/${id}`).set('x-admin-key', ADMIN_KEY).send({ data: { size: 'xxl', note: 'third' } });
            expect(changed.status).to.equal(400);
            expect(started.formio.submissions[id].data.note).to.equal('second');
        });

        it('lets submission_update change another field of such a record, and refuses an invented value', async () => {
            const id = seed();
            const project: any = started.server.uagProject;
            const tool = await submissionUpdate(project);
            const extra = { authInfo: new AuthRequest(project, true) };
            const kept: any = await tool.execute({ form_name: 'shirt', submission_id: id, updates: [{ data_path: 'note', new_value: 'second' }] } as any, extra);
            expect(kept.isError).to.not.equal(true);
            expect(started.formio.submissions[id].data).to.include({ size: 'xl', note: 'second' });
            const changed: any = await tool.execute({ form_name: 'shirt', submission_id: id, updates: [{ data_path: 'size', new_value: 'xxl' }] } as any, extra);
            expect(changed.isError).to.equal(true);
            expect(started.formio.submissions[id].data.size).to.equal('xl');
        });
    });
});
