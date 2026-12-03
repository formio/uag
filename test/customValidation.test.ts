import { expect } from 'chai';
import { AuthRequest, ProjectInterface } from '@formio/appserver';
import './agent/fixtures';
import { MockProjectInterface } from './tools/mock';
import { UAGServer } from '../src';
import { allTools } from '../src/agent/tools';
import { collectData } from '../src/tools/collectData';
import { ResponseTemplate, UAGTemplate } from '../src/template';
import { customValidationErrorMode, guardCustomValidation } from '../src/customValidation';
import { FakeFormio } from './helpers/fakeFormio';

/**
 * A custom validation that can only run in the browser (it calls a method of
 * the renderer's component instance), as in formio/uag#47. On the server it
 * throws, and Form.io logs the error and accepts the value.
 */
const BROWSER_ONLY = "valid = instance.checkCode() ? true : 'Invalid code'";

const reproForm = (extra: any[] = []) => ({
    title: 'Repro custom validation', name: 'reproValidation', path: 'reprovalidation', type: 'form', display: 'form', tags: ['uag'],
    components: [
        { type: 'textfield', key: 'code', label: 'Code', input: true, validate: { required: true, custom: BROWSER_ONLY, customMessage: 'Invalid code' } },
        ...extra,
        { type: 'button', key: 'submit', action: 'submit', input: true }
    ],
    access: [], submissionAccess: []
});

const ruled = { type: 'textfield', key: 'other', label: 'Other', input: true, validate: { custom: "valid = input === 'ok' ? true : 'Must be ok'" } };

describe('Custom validations the server cannot run', () => {
    const auth: any = { admin: true };
    let saved: string | undefined;
    beforeEach(() => { saved = process.env.CUSTOM_VALIDATION_ERRORS; delete process.env.CUSTOM_VALIDATION_ERRORS; });
    afterEach(() => {
        if (saved === undefined) delete process.env.CUSTOM_VALIDATION_ERRORS;
        else process.env.CUSTOM_VALIDATION_ERRORS = saved;
    });

    const formOf = (config: Record<string, any> = {}, extra: any[] = [ruled]) => {
        const project = new MockProjectInterface({ reproValidation: reproForm(extra) });
        project.mockConfig = config;
        return { project, form: project.forms.reproValidation as any };
    };

    describe('the mode', () => {
        it('is report by default, and invalid from config or CUSTOM_VALIDATION_ERRORS, config first', () => {
            expect(customValidationErrorMode({})).to.equal('report');
            expect(customValidationErrorMode({ customValidationErrors: 'invalid' })).to.equal('invalid');
            expect(customValidationErrorMode({ customValidationErrors: 'something' })).to.equal('report');
            process.env.CUSTOM_VALIDATION_ERRORS = 'invalid';
            expect(customValidationErrorMode({})).to.equal('invalid');
            expect(customValidationErrorMode({ customValidationErrors: 'report' })).to.equal('report');
        });

        it('guards the code so that a throw comes back as a value, ending on its own line', () => {
            const guarded = guardCustomValidation('valid = input // a trailing comment');
            expect(guarded).to.match(/^try \{\nvalid = input \/\/ a trailing comment\n\}/);
            expect(guarded.endsWith('\n')).to.equal(true);
        });
    });

    describe('report (the default)', () => {
        it('accepts the value, as Form.io does, and lists the field as not checked', async () => {
            const { form } = formOf();
            const errors = await form.validateData({ data: { code: 'anything', other: 'ok' } }, auth);
            expect(errors).to.deep.equal([]);
            const fields = await form.getFields({ data: { code: 'anything', other: 'ok' } }, auth);
            expect(fields.errors).to.deep.equal([]);
            expect(fields.unchecked).to.have.length(1);
            expect(fields.unchecked[0]).to.include({ label: 'Code', path: 'code' });
            expect(fields.unchecked[0].error).to.match(/instance/);
        });

        it('still runs custom validations the server can run, with their own messages', async () => {
            const { form } = formOf();
            const fields = await form.getFields({ data: { code: 'anything', other: 'bad' } }, auth);
            expect(fields.errors).to.deep.equal([{ label: 'Other', path: 'other', error: 'Must be ok' }]);
            expect((await form.getFields({ data: { code: 'anything', other: 'ok' } }, auth)).errors).to.deep.equal([]);
        });

        it('says nothing of an empty field: there is no value to check', async () => {
            const { form } = formOf();
            const fields = await form.getFields({ data: { other: 'ok' } }, auth);
            expect(fields.unchecked).to.deep.equal([]);
        });

        it('reports a custom validation that does not compile', async () => {
            const { form } = formOf({}, [{ ...ruled, validate: { custom: 'valid = (' } }]);
            const fields = await form.getFields({ data: { code: 'anything', other: 'x' } }, auth);
            expect(fields.unchecked.map((item: any) => item.path)).to.deep.equal(['code', 'other']);
            expect(fields.unchecked[1].error).to.equal('the server could not run it');
        });

        it('tells the agent in the collect_field_data response', async () => {
            const { project } = formOf();
            const tool = await collectData(project);
            const result = await tool.execute({ form_name: 'reproValidation', form_data: {}, updates: [{ data_path: 'code', new_value: 'anything' }, { data_path: 'other', new_value: 'ok' }] }, { authInfo: auth });
            expect(result.template).to.equal(ResponseTemplate.allFieldsCollected);
            expect(result.data.unchecked.map((item: any) => item.path)).to.deep.equal(['code']);
        });

        it('renders the notice the built-in templates show', () => {
            const template = new UAGTemplate();
            const unchecked = [{ label: 'Code', path: 'code', error: 'instance is not defined' }];
            const notice = template.renderTemplate(ResponseTemplate.uncheckedValidations, { unchecked });
            expect(notice).to.include('Custom validations not checked');
            expect(notice).to.include('**Code (code)**: instance is not defined');
            expect(template.renderTemplate(ResponseTemplate.uncheckedValidations, { unchecked: [] }).trim()).to.equal('');
            const submitted = template.renderTemplate(ResponseTemplate.formSubmitted, { form: { title: 'F' }, submissionId: '1', submittedFieldsCount: 1, dataSummary: '', uncheckedNotice: notice });
            expect(submitted).to.include('Custom validations not checked');
            // A template rendered without the notice (a module's own call) still renders.
            expect(template.renderTemplate(ResponseTemplate.formSubmitted, { form: { title: 'F' }, submissionId: '1', submittedFieldsCount: 1, dataSummary: '' })).to.include('Form Submitted');
        });
    });

    describe('invalid', () => {
        it('makes the field invalid, saying the validation could not be run on the server', async () => {
            const { form } = formOf({ customValidationErrors: 'invalid' });
            const errors = await form.validateData({ data: { code: 'anything', other: 'ok' } }, auth);
            expect(errors).to.have.length(1);
            expect(errors[0]).to.include({ label: 'Code', path: 'code' });
            // Not the form's own "Invalid code": the value is not known to be wrong.
            expect(errors[0].error).to.match(/^The custom validation of Code could not be run on the server \(instance is not defined\)/);
        });

        it('is set by CUSTOM_VALIDATION_ERRORS too, and leaves empty fields and working validations alone', async () => {
            process.env.CUSTOM_VALIDATION_ERRORS = 'invalid';
            const { form } = formOf();
            expect(await form.validateData({ data: { other: 'ok' } }, auth)).to.deep.equal([]);
            expect((await form.validateData({ data: { code: 'x', other: 'bad' } }, auth)).map((error: any) => error.path)).to.deep.equal(['code', 'other']);
        });
    });

    describe('submit_completed_form, through the UAG to Form.io', function () {
        this.timeout(20000);
        let formio: FakeFormio;
        let server: UAGServer;

        async function start(config: Record<string, any> = {}) {
            formio = new FakeFormio({ roles: { anonymous: { title: 'Anonymous', admin: false, default: true } }, forms: { reproValidation: reproForm() } });
            await formio.start();
            server = new UAGServer({
                project: formio.endpoint.replace('127.0.0.1', 'localhost'), ttl: 0, retries: 1, license: '',
                auth: { adminKey: 'admin-key', secret: 'test-secret' }, ...config
            } as any);
            await server.initialize();
            await server.router();
            const project = server.uagProject!;
            const tool = (await allTools(project)).find((item) => item.name === 'submit_completed_form')!;
            return (form_data: any) => tool.execute({ form_name: 'reproValidation', form_data }, { authInfo: new AuthRequest(project, true), project });
        }

        afterEach(async () => {
            (server?.uagProject as any)?.destroy?.();
            ProjectInterface.module = undefined;
            await formio?.stop();
        });

        it('report: saves the submission, and the response says the custom validation was not checked', async () => {
            const submit = await start();
            const result = await submit({ code: 'anything' });
            const text = result.content.map((item: any) => item.text).join('\n');
            expect(result.isError, text).to.not.equal(true);
            expect(text).to.include('Form Submitted Successfully');
            expect(text).to.include('Custom validations not checked');
            expect(text).to.include('**Code (code)**');
            expect(formio.forwarded('POST')).to.have.length(1);
        });

        it('invalid: refuses the submission, naming the field, and sends nothing to Form.io', async () => {
            const submit = await start({ customValidationErrors: 'invalid' });
            const result = await submit({ code: 'anything' });
            const text = result.content.map((item: any) => item.text).join('\n');
            expect(result.isError).to.equal(true);
            expect(text).to.include('could not be run on the server');
            expect(formio.forwarded('POST')).to.have.length(0);
        });
    });
});
