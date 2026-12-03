import { expect } from 'chai';
import { AuthRequest, ProjectInterface } from '@formio/appserver';
import { UAGServer } from '../../src';
import { UAGProjectInterface } from '../../src/UAGProjectInterface';
import { getFormFields } from '../../src/tools/getFormFields';
import { getFieldInfo } from '../../src/tools/getFieldInfo';
import { collectData } from '../../src/tools/collectData';
import { submitCompletedForm } from '../../src/tools/submitForm';
import { ResponseTemplate } from '../../src/template';
import { FakeFormio } from '../helpers/fakeFormio';

/**
 * A nested form component (`type: "form"`) refers to another form of the
 * project: by id once the form is loaded from Form.io, by name in a project
 * template. Its fields are those of that form, under `<key>.data.`.
 */
describe('Nested forms referenced by id or name', function () {
    this.timeout(20000);

    const required = (key: string, label: string) => ({ type: 'textfield', key, label, input: true, validate: { required: true } });
    let formio: FakeFormio;
    let project: UAGProjectInterface;
    let auth: AuthRequest;

    before(async () => {
        const forms: Record<string, any> = {
            reproAddress: {
                title: 'Repro address', name: 'reproAddress', path: 'reproaddress', type: 'form', display: 'form',
                components: [required('street', 'Street')]
            },
            reproChild: {
                title: 'Repro child', name: 'reproChild', path: 'reprochild', type: 'form', display: 'form',
                // Referred to by name, as a project template refers to a form.
                components: [required('firstName', 'First name'), { type: 'form', key: 'address', label: 'Address', input: true, form: 'reproAddress' }]
            },
            reproNested: {
                title: 'Repro nested', name: 'reproNested', path: 'repronested', type: 'form', display: 'form', tags: ['uag'],
                components: [
                    required('subject', 'Subject'),
                    // Referred to by id below, as Form.io stores the form.
                    { type: 'form', key: 'person', label: 'Person', input: true },
                    { type: 'button', key: 'submit', action: 'submit', input: true }
                ]
            }
        };
        formio = new FakeFormio({ roles: { anonymous: { title: 'Anonymous', admin: false, default: true } }, forms });
        forms.reproNested.components[1].form = formio.formIds.reproChild;
        await formio.start();
        const saved: Record<string, string | undefined> = {};
        for (const name of ['MONGO', 'UAG_DATABASE', 'LICENSE_KEY', 'UAG_LICENSE', 'MCP_OAUTH', 'PROJECT_KEY']) {
            saved[name] = process.env[name];
            delete process.env[name];
        }
        try {
            const server = new UAGServer({ project: formio.endpoint, ttl: 0, retries: 1, license: '', auth: { adminKey: 'admin-key', secret: 'nested-secret' } } as any);
            await server.initialize();
            await server.router();
            project = server.uagProject!;
        }
        finally {
            for (const [name, value] of Object.entries(saved)) {
                if (value === undefined) delete process.env[name];
                else process.env[name] = value;
            }
        }
        project.uagTemplate = { renderTemplate: (_name: string, data: any) => JSON.stringify(data) } as any;
        project.mcpResponse = ((template: ResponseTemplate, data: any = {}, isError = false) => ({ template, data, isError })) as any;
        auth = new AuthRequest(project, true);
    });

    after(async () => {
        (project as any)?.destroy?.();
        ProjectInterface.module = undefined;
        await formio?.stop();
    });

    const paths = (list: string) => JSON.parse(list).fields.map((field: any) => field.path);

    it('lists the nested form as required at the root when its form has a required field', async () => {
        const tool = await getFormFields(project);
        const result = await tool.execute({ form_name: 'reproNested', criteria: 'required' }, { authInfo: auth });
        expect(result.template).to.equal(ResponseTemplate.getFormFields);
        expect(paths(result.data.fieldList)).to.deep.equal(['subject', 'person']);
    });

    it('lists the fields of the nested form with parent_path', async () => {
        const tool = await getFormFields(project);
        const result = await tool.execute({ form_name: 'reproNested', criteria: 'required', parent_path: 'person' }, { authInfo: auth });
        expect(result.template).to.equal(ResponseTemplate.getFormFields);
        expect(result.data.parent).to.include({ isForm: true, data_path: 'person' });
        expect(result.data.parentDataPath).to.equal('person.data');
        // The form nested in it is listed as one field, not its fields.
        expect(paths(result.data.fieldList)).to.deep.equal(['person.data.firstName', 'person.data.address']);
    });

    it('lists the fields of a form nested two levels deep with parent_path', async () => {
        const tool = await getFormFields(project);
        const result = await tool.execute({ form_name: 'reproNested', criteria: 'required', parent_path: 'person.data.address' }, { authInfo: auth });
        expect(result.template).to.equal(ResponseTemplate.getFormFields);
        expect(result.data.parent).to.include({ isForm: true, label: 'Address' });
        expect(result.data.parentDataPath).to.equal('person.data.address.data');
        expect(paths(result.data.fieldList)).to.deep.equal(['person.data.address.data.street']);
    });

    it('gives the info of a nested form field', async () => {
        const tool = await getFieldInfo(project);
        const result = await tool.execute({ form_name: 'reproNested', field_paths: ['person.data.firstName'] }, { authInfo: auth });
        const fields = JSON.parse(result.data.fields).fields;
        expect(fields).to.have.length(1);
        expect(fields[0]).to.include({ path: 'person.data.firstName', label: 'First name', type: 'textfield' });
    });

    it('keeps the value collected for a nested form field', async () => {
        const tool = await collectData(project);
        const result = await tool.execute({
            form_name: 'reproNested',
            form_data: { subject: 'Hello' },
            parent_path: 'person',
            updates: [{ data_path: 'person.data.firstName', new_value: 'Mario' }]
        }, { authInfo: auth });
        // The address form nested in the person form is still to collect.
        expect(result.template).to.equal(ResponseTemplate.fieldCollectedNext);
        expect(paths(result.data.fields)).to.deep.equal(['person.data.address']);
        const summary = JSON.parse(result.data.dataSummary).data;
        expect(summary.find((item: any) => item.path === 'person.data.firstName')).to.include({ value: '"Mario"' });
    });

    it('collects every nested form field', async () => {
        const tool = await collectData(project);
        const result = await tool.execute({
            form_name: 'reproNested',
            form_data: { subject: 'Hello', 'person.data.firstName': 'Mario' },
            updates: [{ data_path: 'person.data.address.data.street', new_value: 'Via Roma 1' }]
        }, { authInfo: auth });
        expect(result.template).to.equal(ResponseTemplate.allFieldsCollected);
        const summary = JSON.parse(result.data.dataSummary).data;
        expect(summary.find((item: any) => item.path === 'person.data.address.data.street')).to.include({ value: '"Via Roma 1"' });
    });

    it('submits the values of the nested forms to Form.io', async () => {
        const tool = await submitCompletedForm(project);
        const result = await tool.execute({
            form_name: 'reproNested',
            form_data: { subject: 'Hello', person: { data: { firstName: 'Mario', address: { data: { street: 'Via Roma 1' } } } } }
        }, { authInfo: auth });
        expect(result.template, JSON.stringify(result.data)).to.equal(ResponseTemplate.formSubmitted);
        const forwarded = formio.forwarded('POST');
        expect(forwarded).to.have.length(1);
        expect(forwarded[0].body.data).to.deep.include({
            subject: 'Hello',
            person: { data: { firstName: 'Mario', address: { data: { street: 'Via Roma 1' } } } }
        });
    });

    it('leaves the form it serves as it is', async () => {
        const form: any = await project.getForm('reproNested');
        expect(form.form.components[1].components).to.equal(undefined);
    });
});
