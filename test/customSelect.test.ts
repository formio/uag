import { expect } from 'chai';
// Loaded first: it and the mock project import each other.
import './agent/fixtures';
import { getFieldInfo } from '../src/tools/getFieldInfo';
import { collectData } from '../src/tools/collectData';
import { ResponseTemplate } from '../src/template';
import { UAGFormInterface } from '../src/UAGFormInterface';
import { MockProjectInterface } from './tools/mock';

/**
 * A select whose options come from custom code (`dataSrc: "custom"`), as in
 * formio/uag#46: the agent is given the options the form would show, worked out
 * on the server with the data collected so far, and a value outside them is
 * refused. Code that loads its options asynchronously cannot run there: the
 * agent is told the options are not available, and no value is refused for it.
 */
const auth: any = { formPermissions: () => ({ create: true, read: true, update: true }) };

const select = (key: string, custom: string, extra: Record<string, any> = {}) => ({
    type: 'select', key, label: key[0].toUpperCase() + key.slice(1), input: true,
    dataSrc: 'custom', data: { custom }, ...extra
});

const COLORS = "values = [{label: 'Red', value: 'red'}, {label: 'Blue', value: 'blue'}]";
const REGIONS = "values = data.country === 'us' ? [{label: 'Texas', value: 'tx'}, {label: 'Ohio', value: 'oh'}] : [{label: 'Ontario', value: 'on'}]";
const ASYNC = "fetch('https://example.com/colors').then((res) => res.json()).then((items) => instance.setItems(items))";

function project() {
    const form = (name: string, components: any[]) => ({ title: name, name, tags: ['uag'], components });
    return new MockProjectInterface({
        // The form of the issue: no value property, so the form stores the whole item.
        reproSelect: form('reproSelect', [select('color', COLORS, { validate: { required: true } })]),
        colors: form('colors', [select('color', COLORS, { valueProperty: 'value', validate: { required: true } })]),
        regions: form('regions', [
            { type: 'textfield', key: 'country', label: 'Country', input: true },
            select('region', REGIONS, { valueProperty: 'value' })
        ]),
        rows: form('rows', [{
            type: 'datagrid', key: 'addresses', label: 'Addresses', input: true,
            components: [
                { type: 'textfield', key: 'country', label: 'Country', input: true },
                select('region', REGIONS.replace('data.country', 'row.country'), { valueProperty: 'value' })
            ]
        }]),
        remote: form('remote', [select('color', ASYNC, { valueProperty: 'value', validate: { required: true } })]),
        multiple: form('multiple', [select('color', COLORS, { valueProperty: 'value', multiple: true })]),
        sandboxed: form('sandboxed', [select('color', "values = [{label: typeof process + ' ' + typeof require, value: 'x'}]", { valueProperty: 'value' })]),
        endless: form('endless', [select('color', 'while (true) {}', { valueProperty: 'value' })]),
        // The form asks Form.io to check the value too, which runs the code without the form data.
        checked: form('checked', [
            { type: 'textfield', key: 'country', label: 'Country', input: true },
            select('color', COLORS, { valueProperty: 'value', validate: { onlyAvailableItems: true } }),
            select('region', REGIONS, { valueProperty: 'value', validate: { onlyAvailableItems: true } })
        ])
    });
}

/** The options get_field_info gives the agent for a field. */
async function optionsOf(mock: MockProjectInterface, form_name: string, path: string, form_data?: Record<string, any>) {
    const tool = await getFieldInfo(mock);
    const result = await tool.execute({ form_name, field_paths: [path], ...(form_data ? { form_data } : {}) } as any, { authInfo: auth });
    expect(result.template).to.equal(ResponseTemplate.getFormFieldsInfo);
    const field = JSON.parse(result.data.fields).fields.find((f: any) => f.path === path);
    return field.options;
}

async function errorsOf(mock: MockProjectInterface, form_name: string, data: Record<string, any>) {
    const form = mock.forms[form_name] as UAGFormInterface;
    return form.validateData(form.convertToSubmission(data), auth);
}

describe('Select with custom options (dataSrc "custom")', function () {
    this.timeout(15000);

    describe('the options the agent is given', () => {
        it('are the options the code gives, with the value the form stores', async () => {
            expect(await optionsOf(project(), 'colors', 'color')).to.deep.equal([
                { label: 'Red', value: 'red' },
                { label: 'Blue', value: 'blue' }
            ]);
        });

        it('are the whole item for a select without a value property, as the form stores it', async () => {
            expect(await optionsOf(project(), 'reproSelect', 'color')).to.deep.equal([
                { label: 'Red', value: { label: 'Red', value: 'red' } },
                { label: 'Blue', value: { label: 'Blue', value: 'blue' } }
            ]);
        });

        it('are worked out with the form data collected so far', async () => {
            const mock = project();
            expect((await optionsOf(mock, 'regions', 'region', { country: 'us' })).map((o: any) => o.value)).to.deep.equal(['tx', 'oh']);
            expect((await optionsOf(mock, 'regions', 'region', { country: 'ca' })).map((o: any) => o.value)).to.deep.equal(['on']);
        });

        it('are listed by collect_field_data for the data it is given', async () => {
            const mock = project();
            const tool = await collectData(mock);
            const result = await tool.execute({
                form_name: 'colors', form_data: {}, updates: []
            } as any, { authInfo: auth });
            expect(result.template).to.equal(ResponseTemplate.fieldCollectedNext);
            const color = JSON.parse(result.data.fields).fields.find((f: any) => f.path === 'color');
            expect(color.options).to.deep.equal([{ label: 'Red', value: 'red' }, { label: 'Blue', value: 'blue' }]);
        });

        it('say the options are not available when the code loads them asynchronously, rather than listing none', async () => {
            const options = await optionsOf(project(), 'remote', 'color');
            expect(options).to.have.length(1);
            expect(options[0].label).to.match(/^\*\* OPTIONS NOT AVAILABLE \*\*/);
            expect(options[0].value).to.match(/cannot run on the server/);
        });
    });

    describe('the code', () => {
        it('runs in the sandbox, without Node', async () => {
            expect(await optionsOf(project(), 'sandboxed', 'color')).to.deep.equal([{ label: 'undefined undefined', value: 'x' }]);
        });

        it('is stopped by the sandbox timeout, and the tool says so', async () => {
            const tool = await getFieldInfo(project());
            const result = await tool.execute({ form_name: 'endless', field_paths: ['color'] } as any, { authInfo: auth });
            expect(result.template).to.equal(ResponseTemplate.getFormFieldsError);
            expect(result.data.error).to.match(/timed out/);
        });
    });

    describe('the value the agent gives', () => {
        it('is refused when it is not one of the options', async () => {
            const errors = await errorsOf(project(), 'colors', { color: 'green' });
            expect(errors.map((e) => e.path)).to.deep.equal(['color']);
            expect(errors[0].error).to.match(/invalid/i);
        });

        it('is accepted when it is one of the options', async () => {
            expect(await errorsOf(project(), 'colors', { color: 'red' })).to.deep.equal([]);
        });

        it('is refused, for a select without a value property, unless it is one of the items', async () => {
            const mock = project();
            expect((await errorsOf(mock, 'reproSelect', { color: 'green' })).map((e) => e.path)).to.deep.equal(['color']);
            expect(await errorsOf(mock, 'reproSelect', { color: { label: 'Red', value: 'red' } })).to.deep.equal([]);
        });

        it('is checked against the options for the data it comes with', async () => {
            const mock = project();
            expect(await errorsOf(mock, 'regions', { country: 'us', region: 'tx' })).to.deep.equal([]);
            expect((await errorsOf(mock, 'regions', { country: 'ca', region: 'tx' })).map((e) => e.path)).to.deep.equal(['region']);
        });

        it('is checked against the options of its own row in a table', async () => {
            const errors = await errorsOf(project(), 'rows', {
                addresses: [{ country: 'us', region: 'tx' }, { country: 'ca', region: 'tx' }]
            });
            expect(errors.map((e) => e.path)).to.deep.equal(['addresses[1].region']);
        });

        it('is checked value by value for a multiple select', async () => {
            const mock = project();
            expect(await errorsOf(mock, 'multiple', { color: ['red', 'blue'] })).to.deep.equal([]);
            expect((await errorsOf(mock, 'multiple', { color: ['red', 'green'] })).length).to.equal(1);
        });

        it('is refused once when the form also asks Form.io to check it', async () => {
            const errors = await errorsOf(project(), 'checked', { country: 'us', color: 'green', region: 'tx' });
            expect(errors.map((e) => e.path)).to.deep.equal(['color']);
        });

        it('is checked with the form data when the form also asks Form.io to check it', async () => {
            const mock = project();
            expect(await errorsOf(mock, 'checked', { country: 'us', region: 'tx' })).to.deep.equal([]);
            expect((await errorsOf(mock, 'checked', { country: 'us', region: 'on' })).map((e) => e.path)).to.deep.equal(['region']);
        });

        it('is refused by collect_field_data', async () => {
            const tool = await collectData(project());
            const result = await tool.execute({
                form_name: 'colors', form_data: {}, updates: [{ data_path: 'color', new_value: 'green' }]
            } as any, { authInfo: auth });
            expect(result.template).to.equal(ResponseTemplate.fieldValidationErrors);
            expect(result.data.invalidFields.map((e: any) => e.path)).to.deep.equal(['color']);
        });

        it('is refused before a submission is saved', async () => {
            const form = project().forms.colors as UAGFormInterface;
            const scope = await form.preSave(form.convertToSubmission({ color: 'green' }), auth);
            expect(scope.errors.map((e: any) => e.context?.path)).to.deep.equal(['color']);
        });

        it('is not refused when the options cannot be worked out on the server', async () => {
            expect(await errorsOf(project(), 'remote', { color: 'anything' })).to.deep.equal([]);
        });
    });

    describe('in a chat', () => {
        it('gives the chat the options', async () => {
            const form = project().forms.colors as UAGFormInterface;
            const { fields } = await form.chatFields({ data: {} } as any, auth);
            expect(fields.find((f) => f.path === 'color')!.options).to.deep.equal([{ label: 'Red', value: 'red' }, { label: 'Blue', value: 'blue' }]);
        });

        it('leaves a select whose options are objects to the form, since a chat offers only plain values', async () => {
            const form = project().forms.reproSelect as UAGFormInterface;
            const { fields, unsupported } = await form.chatFields({ data: {} } as any, auth);
            expect(fields.map((f) => f.path)).to.not.include('color');
            expect(unsupported).to.deep.equal([{ path: 'color', label: 'Color', required: true, empty: true }]);
        });
    });
});
