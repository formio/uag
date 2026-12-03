import { AppServerForm, AuthRequest, FormInterface, InterpolatedError } from "@formio/appserver";
import { describeBinary, flagOn, isBinaryComponent } from "./formflow";
import { isRichText, RICH_TEXT_RULE, sanitizeRichText } from "./richText";
import type { FormflowForm, FormflowTask } from "./formflow";
import {
    Component,
    TextFieldComponent,
    TextAreaComponent,
    DateTimeComponent,
    ContentComponent,
    DayComponent,
    SelectComponent,
    HasChildComponents,
    Utils,
    Submission,
    Processors,
    DataObject,
    componentHasValue,
    interpolateErrors,
    ComponentPaths,
    Evaluator,
    ProcessorInfo,
    evaluate,
    evaluationRules,
    shouldSkipValidation,
    validateProcess
} from "@formio/core";
import { set, get, isEmpty, isObjectLike, isEqual, isString } from "lodash";
import { UAGForm } from "./config";
import { ParentInfo } from "./tools";
import { NodeHtmlMarkdown } from 'node-html-markdown'
import { Router } from "express";
import { agentCredentials, FormAgentRouter } from "./agent/router";
import type { UAGProjectInterface } from "./UAGProjectInterface";
import { customValidationErrorMode, customValidationProcessor, recordUncheckedValidations, uncheckedValidations, UncheckedValidation } from "./customValidation";

export type UAGComponentInfo = {
    path: string;
    label: string;
    type: string;
    format: string;
    description: string;
    validation: any;
    /** The value is what the form stores: text, a number, or a whole item for a select that stores items. */
    options?: { label: string; value: any }[];
    prompt?: string;
    nested?: boolean;
    rule?: string;
};

export type UAGData = Array<{ label: string; value: any, path: string, prefix?: string }>;
export type UAGSubmission = {
    _id?: string;
    data: UAGData;
    created?: string | Date;
    modified?: string | Date;
}

export type FormFieldError = {
    label: string,
    path: string,
    error: string
};

export type FormFieldInfo = {
    rowIndex: number;
    total: number;
    totalRequired: number;
    totalRequiredCollected: number;
    errors: FormFieldError[];
    /** Fields with a value whose custom validation could not be run on the server, so it did not check them. */
    unchecked: UncheckedValidation[];
    required: {
        rules: Record<string, string>,
        components: UAGComponentInfo[]
    },
    optional: {
        rules: Record<string, string>,
        components: UAGComponentInfo[]
    };
}

/** A field a chat may collect, with its current value. */
export type ChatField = UAGComponentInfo & {
    required: boolean;
    empty: boolean;
    value: any;
};

/** A component a chat cannot collect yet. */
export type ChatUnsupportedField = { path: string; label: string; required: boolean; empty: boolean };

export type ChatFields = {
    fields: ChatField[];
    unsupported: ChatUnsupportedField[];
    errors: FormFieldError[];
};

/** Component types a chat cannot collect yet: tables, nested forms, uploads, drawings and the like. */
const CHAT_UNSUPPORTED = new Set([
    'datagrid', 'editgrid', 'datatable', 'dynamicWizard', 'tagpad', 'form', 'datamap', 'address',
    'file', 'signature', 'sketchpad', 'datasource', 'password', 'captcha'
]);

export type UAGFields = {
    task: string;
    criteria: string;
    components: Record<string, UAGComponentInfo>;
    /** Data paths of the components flagged `uagField: "input"`: the source text for extraction and decisions. */
    inputs?: string[];
    /** Task-level settings, read from the custom properties of the task's criteria component (e.g. `uagEngine`, `uagTools`). */
    settings?: Record<string, string>;
}

/** Form.io's check that a value is one of a select's options (`validate.onlyAvailableItems`). */
const AVAILABLE_ITEMS = evaluationRules.find((rule) => rule.name === 'validateAvailableItems');

/** A select whose options come from custom code. */
function isCustomSelect(component: Component | undefined): component is SelectComponent {
    return component?.type === 'select' && (component as SelectComponent).dataSrc === 'custom';
}

/** A select with static values (`dataSrc: "values"`, or no source with `data.values`). */
function isValuesSelect(component: Component | undefined): component is SelectComponent {
    if (component?.type !== 'select') return false;
    const { dataSrc, data } = component as SelectComponent;
    return (dataSrc === 'values' || dataSrc === undefined) && Array.isArray((data as any)?.values);
}

/** A radio with static values: one fed by a URL has none on the server. */
function isValuesRadio(component: Component | undefined): boolean {
    return component?.type === 'radio' && (component as any).dataSrc !== 'url' && Array.isArray((component as any).values);
}

/**
 * A value as it is compared with the options: text, numbers and booleans as text, whole
 * items as they are. Form.io normalizes a submitted value ("1" becomes 1, "true" becomes
 * true) while options keep their values as written; and its check skips numbers and
 * booleans, which lodash's isEmpty counts as empty.
 */
function comparable(value: any): any {
    return isObjectLike(value) ? value : String(value);
}

/** An option of a custom select: its label, the value the agent sends, and the value the form stores. */
export type CustomSelectOption = { label: string; value: any; stored: any };

/**
 * The components inside a layout or container flagged with `uag`, which makes
 * each input inside it one of the task's fields. Panels, fieldsets, wells, tabs
 * and containers hold theirs in `components`; columns in each column's
 * `components`; tables in each cell's. Null for a component that holds none.
 */
function layoutChildren(component: Component): Component[] | null {
    const comp: any = component;
    if (Array.isArray(comp.components)) return comp.components;
    if (Array.isArray(comp.columns)) return comp.columns.flatMap((column: any) => column?.components || []);
    if (Array.isArray(comp.rows)) return comp.rows.flat().flatMap((cell: any) => cell?.components || []);
    return null;
}

/** Whether a data path is below another: "customer.name" and "customer[0].name" are below "customer", "customerNotes" is not. */
function isBelow(path: string, parent: string): boolean {
    const rest = path.slice(parent.length);
    return path.startsWith(parent) && (rest.startsWith('.') || rest.startsWith('['));
}

export class UAGFormInterface extends FormInterface implements FormflowForm {
    // Declared rather than initialized: FormInterface's constructor calls setForm(), which sets
    // these, and an initializer would run after it and reset them.
    declare public uag: UAGForm | null;
    declare public uagFields: Record<string, UAGFields>;

    /** The stored submission an update saves over, by the submission being saved (see preSave). */
    private storedSubmissions = new WeakMap<Submission, Submission>();

    /**
     * The form's routes, with its agent operations (`agent/extract`, `agent/decide`,
     * `agent/generate`, `agent/chat`) beside its submissions: the project's authentication has
     * already run, and the form is the one of the URL.
     */
    async router(): Promise<Router> {
        const router = await super.router();
        const project = this.project as unknown as UAGProjectInterface;
        router.use(FormAgentRouter(project, agentCredentials(project)));
        return router;
    }

    /**
     * Sets the form, deriving its UAG registration and agent fields from it. The form is set again
     * whenever it loads, and whenever a TTL refresh or a deploy brings a new version, so both are
     * rebuilt from the form each time rather than added to what an earlier version left.
     */
    setForm(form: AppServerForm): AppServerForm {
        this.uagFields = {};
        const result = super.setForm(form);
        const machineName = result.machineName;
        this.uag = result.tags?.includes('uag') ? {
            machineName,
            name: result.name || result.path || machineName,
            title: result.title || result.name || machineName,
            description: result.properties?.description || `A form to submit new ${result.title} records.`
        } : null;
        return result;
    }

    setComponent(
        form: AppServerForm,
        component: Component,
        path: string,
        components: Component[] | undefined,
        parent: Component | undefined,
        paths: ComponentPaths | undefined
    ): void {
        if (form.tags?.includes('uag') && component.properties?.uag) {
            const task = component.properties?.uag;
            if (!this.uagFields) {
                this.uagFields = {};
            }
            let uagFields: any = this.uagFields[task];
            if (!uagFields) {
                uagFields = { task, components: {} };
            }
            if (component.properties?.uagField) {
                const property = component.properties?.uagField;
                if (property === 'input') {
                    // An input can be a single field or a nested component; for a
                    // nested one, every child value under this path is input.
                    const inputPath = paths?.dataPath || component.key;
                    uagFields.inputs = [...(uagFields.inputs || []), inputPath];
                }
                else if ((component as ContentComponent)?.html) {
                    uagFields[property] = this.htmlToMarkdown((component as ContentComponent).html);
                }
                if (property === 'criteria') {
                    const { uag, uagField, ...settings } = component.properties || {};
                    uagFields.settings = { ...(uagFields.settings || {}), ...settings };
                }
            }
            else {
                const children = layoutChildren(component);
                if (children) {
                    Utils.eachComponent(children, (subComp, subPath) => {
                        subPath = paths?.dataPath ? `${paths.dataPath}.${subPath}` : subPath;
                        const compInfo = this.getComponentInfo(subComp, subPath);
                        compInfo.rule = this.getComponentValueRule(subComp);
                        uagFields.components[compInfo.path] = compInfo;
                    });
                }
                else {
                    const compInfo = this.getComponentInfo(component, paths?.dataPath || '');
                    compInfo.rule = this.getComponentValueRule(component);
                    uagFields.components[compInfo.path] = compInfo;
                }
            }
            this.uagFields[task] = uagFields;
        }
        return super.setComponent(form, component, path, components, parent, paths);
    }

    getComponentFormat(component: Component): string {
        switch (component.type) {
            case 'phoneNumber':
                return (component as TextFieldComponent).inputMask || '(999) 999-9999';
            case 'datetime':
                return (component as DateTimeComponent).widget?.format || 'yyyy-MM-dd hh:mm a';
            case 'day':
                return (component as DayComponent).dayFirst ? 'dd/MM/yyyy' : 'MM/dd/yyyy';
            case 'time':
                return (component as DateTimeComponent).format || 'HH:mm';
            default:
                return '';
        }
    }

    /**
     * The information the agent is given about a component. `context` is the processor context
     * of the component in the data collected so far, which the options of a custom select are
     * worked out with; without it they are worked out with no data.
     */
    getComponentInfo(component: Component, path: string, context?: any): UAGComponentInfo {
        const fieldInfo: UAGComponentInfo = {
            path,
            label: component.label || component.key,
            type: component.type,
            format: this.getComponentFormat(component),
            description: component.description || component.tooltip || '',
            validation: component.validate || {},
        };
        if (component.placeholder) {
            fieldInfo.prompt = component.placeholder;
        }
        // A radio's options are what its rule tells the agent to choose from.
        if (component.type === 'select' || component.type === 'selectboxes' || component.type === 'radio') {
            if ((component as SelectComponent).dataSrc === 'url') {
                fieldInfo.options = [{ label: '** USE fetch_external_data TOOL **', value: `Call the \`fetch_external_data\` tool with \`field_path\`="${path}" to retrieve available options from the external URL.` }];
            } else if ((component as SelectComponent).dataSrc === 'resource') {
                fieldInfo.options = [{ label: '** USE fetch_external_data TOOL **', value: `Call the \`fetch_external_data\` tool with \`field_path\`="${path}" to retrieve available options from the Form.io resource (${((component as SelectComponent).data as any).resource}).` }];
            } else if ((component as SelectComponent).dataSrc === 'json') {
                fieldInfo.options = [{ label: '** ANY VALUE IS ALLOWED **', value: 'Options are not dynamically defined.' }];
            } else if (isCustomSelect(component)) {
                const options = this.customSelectOptions(component, context);
                if (!options) {
                    fieldInfo.options = [{ label: '** OPTIONS NOT AVAILABLE **', value: 'The options of this field are loaded by custom code that cannot run on the server (for example, code that fetches them). Ask the user for the value.' }];
                }
                else if (!options.length) {
                    fieldInfo.options = [{ label: '** NO OPTIONS AVAILABLE **', value: `No options are available for the data collected so far. If they depend on other fields, collect those first, then call the \`get_field_info\` tool with \`form_data\` for \`field_paths\`=["${path}"].` }];
                }
                else {
                    fieldInfo.options = options.map(({ label, value }) => ({ label, value }));
                }
            } else {
                const values = ((component as SelectComponent).data as any)?.values || (component as any).values;
                if (!values || !Array.isArray(values)) {
                    fieldInfo.options = [{ label: '', value: 'No options available' }];
                }
                else {
                    fieldInfo.options = values.map((v: any) => ({ label: v.label, value: v.value }));
                }
            }
        }
        if (component.type === 'datasource') {
            fieldInfo.options = [{ label: '** USE fetch_external_data TOOL **', value: `Call the \`fetch_external_data\` tool with \`field_path\`="${path}" to retrieve data from the external datasource.` }];
        }
        fieldInfo.nested = this.isNestedComponent(component);
        return fieldInfo;
    }

    /**
     * The options a custom select (`dataSrc: "custom"`) shows, as the form would show them. Its
     * code runs in the server's sandbox (isolated-vm, with its timeout) on the data of `context`,
     * the form data collected so far, since the options often depend on other fields. `stored`
     * is what the form stores for an option: the item's `valueProperty`, or the whole item
     * without one. `value` is what the agent is shown and sends: the stored value, or for a
     * whole item its `value`, else its label. Null when the code gives no list: it failed, or
     * it loads the options asynchronously (a fetch, then `instance.setItems()`), which cannot
     * run on the server.
     */
    customSelectOptions(component: SelectComponent, context: any = {}): CustomSelectOption[] | null {
        const code = (component.data as any)?.custom;
        if (!code || typeof code !== 'string') return null;
        const items = evaluate(code, { form: this.form, data: {}, row: {}, ...context, component }, 'values', false, (evalContext: any) => {
            evalContext.values = [];
        });
        if (!Array.isArray(items)) return null;
        return items.map((item: any) => {
            const label = this.selectItemLabel(component, item, context);
            if (component.valueProperty) {
                const value = get(item, component.valueProperty);
                return { label, value, stored: value };
            }
            if (!isObjectLike(item)) {
                return { label, value: item, stored: item };
            }
            return { label, value: item.value !== undefined ? item.value : label, stored: item };
        });
    }

    /**
     * The value the form stores for one the agent sends to a custom select: the whole item for
     * a select without a value property, as the browser saves it. A stored value is kept; else
     * the item whose `value` matches, then the item whose label matches. A value that matches
     * none is kept, for validation to refuse.
     */
    storedSelectValue(options: CustomSelectOption[], value: any): any {
        if (options.some((option) => isEqual(option.stored, value))) return value;
        const match = options.find((option) => isObjectLike(option.stored) && isEqual(option.stored.value, value))
            || options.find((option) => option.label === value);
        return match ? match.stored : value;
    }

    /** The label a select shows for an item: its template, else the item's label, else the item. */
    selectItemLabel(component: SelectComponent, item: any, context: any = {}): string {
        if (component.template) {
            const label = Evaluator.interpolateString(component.template, { data: context.data || {}, row: context.row || {}, item }, { noeval: true });
            const text = String(label ?? '').replace(/<[^>]*>/g, '').trim();
            if (text) return text;
        }
        if (isObjectLike(item)) return item.label ?? JSON.stringify(item);
        return String(item);
    }

    /**
     * The component as Form.io's check of available items (`validateAvailableItems`) sees it,
     * with the options the value must be one of, or null when the server does not have them.
     * Selects with static values and radios are checked against their values; a custom select
     * against the options its code gives for this data. Selects fed by a URL or a resource are
     * not: their options are not on the server (the agent loads them with
     * `fetch_external_data`), and a JSON select tells the agent any value is allowed.
     */
    availableItemsComponent(component: Component, context: any): any {
        // One value at a time (see availableItemsValidation).
        const checked = { multiple: false, validate: { ...(component.validate || {}), onlyAvailableItems: true } };
        const option = (option: any) => ({ ...option, value: comparable(option?.value) });
        if (isValuesRadio(component)) {
            return { ...component, ...checked, values: (component as any).values.map(option) };
        }
        if (isValuesSelect(component)) {
            return { ...component, ...checked, dataSrc: 'values', data: { ...component.data, values: (component.data as any).values.map(option) } };
        }
        if (isCustomSelect(component)) {
            const options = this.customSelectOptions(component, context);
            if (!options) return null;
            const values = options.map(({ label, stored }) => ({ label, value: comparable(stored) }));
            return { ...component, ...checked, dataSrc: 'values', data: { values } };
        }
        return null;
    }

    /**
     * Holds each select and radio to its options, which the agent is told its value must be
     * one of. Form.io checks them only when the form sets `validate.onlyAvailableItems`, and
     * runs a custom select's code without the form data.
     *
     * - Before validation, a value sent to a custom select without a value property becomes the
     *   item the form stores (see storedSelectValue), in each row and for each value of a
     *   multiple select, so validation and the save see what the browser would save.
     * - After the component's own validation, each of its values is checked by Form.io's rule
     *   against the options (see availableItemsComponent), which skips hidden fields and gives a
     *   field one error, even when the form sets `onlyAvailableItems` too. Only the values the
     *   request sets or changes are checked: on an update, a value the stored submission has
     *   there (`stored`) is not, so a record whose saved value has since left the options can
     *   still be updated.
     */
    availableItemsValidation(stored?: Submission): ProcessorInfo<any, any> {
        const isEmptyValue = (value: any) => value == null || value === '' || (isObjectLike(value) && isEmpty(value));
        return {
            name: 'availableItems',
            shouldProcess: () => true,
            process: async (context: any) => {
                const { component, value } = context;
                if (!isCustomSelect(component) || component.valueProperty || isEmptyValue(value)) return;
                const options = this.customSelectOptions(component, context);
                if (!options) return;
                const mapped = (component.multiple && Array.isArray(value))
                    ? value.map((item: any) => this.storedSelectValue(options, item))
                    : this.storedSelectValue(options, value);
                if (!isEqual(mapped, value)) context.value = mapped;
            },
            postProcess: async (context: any) => {
                const { component, path, value } = context;
                if (!AVAILABLE_ITEMS || isEmptyValue(value)) return;
                let values: any[] = (component.multiple && Array.isArray(value)) ? value : [value];
                if (stored) {
                    const storedValue = get(stored.data, path);
                    if (isEqual(value, storedValue)) return;
                    const kept: any[] = Array.isArray(storedValue) ? storedValue : [storedValue];
                    values = values.filter((item) => !kept.some((keptItem) => isEqual(keptItem, item)));
                }
                values = values.filter((item) => !isEmptyValue(item));
                if (!values.length) return;
                const checked = this.availableItemsComponent(component, context);
                if (!checked) return;
                for (const item of values) {
                    await validateProcess({
                        ...context,
                        component: checked,
                        value: comparable(item),
                        rules: [AVAILABLE_ITEMS],
                        skipValidation: shouldSkipValidation
                    });
                }
            }
        } as ProcessorInfo<any, any>;
    }

    isMultiple(component: Component | undefined): boolean {
        if (!component) return false;
        return !!component.multiple || component.type === 'selectboxes' || component.type === 'tags';
    }

    getParentInfoFromComponent(parent: Component | undefined, parent_path?: string): ParentInfo | undefined {
        if (!parent || !parent_path) return undefined;
        const parentInfo: ParentInfo = {
            type: parent.type,
            label: parent.label || parent.key,
            data_path: parent_path
        };
        // The type comes first: the builder saves containers with `tree: true`
        // too, and a container holds one object, not rows.
        if (parent.type === 'form') {
            parentInfo.isForm = true;
        }
        else if (parent.type === 'container') {
            parentInfo.isContainer = true;
        }
        else if (
            (parent as any).tree ||
            parent.type === 'datagrid' ||
            parent.type === 'editgrid'
        ) {
            parentInfo.isTable = true;
        }
        return parentInfo;
    }

    getParentInfo(parent_path?: string): ParentInfo | undefined {
        if (!parent_path) return undefined;
        const parent = this.getComponent(parent_path);
        return this.getParentInfoFromComponent(parent, parent_path);
    }

    getParentLabel(parent?: ParentInfo): string {
        if (parent?.isTable) {
            return `this row within the **${parent.label}** component`;
        } else if (parent?.isForm) {
            return `the **${parent.label}** nested form`;
        } else if (parent?.isContainer) {
            return `the **${parent.label}** container component`;
        }
        return `the **${this.form.title} (${this.form.name})** form`;
    }

    getParentDataPath(parent: ParentInfo | undefined, rowIndex: number = -1): string {
        if (parent?.isTable) {
            return (rowIndex >= 0) ? `${parent.data_path}[${rowIndex}]` : `${parent.data_path}[0]`;
        }
        if (parent?.isForm) {
            return `${parent.data_path}.data`;
        }
        return parent?.data_path || '';
    }

    getParentToolDescription(parent: ParentInfo | undefined): string {
        if (!parent) return '';
        return `To determine what fields are within this component, use the \`get_form_fields\` tool with \`parent_path\`="<data_path>" (e.g. \`parent_path\`="${parent.data_path}"). To collect data for this component, use the \`collect_field_data\` tool with the \`parent_path\` set for the parent's data_path.`;
    }

    getComponentValueRule(component: Component, data_path?: string) {
        const parent = this.getParentInfoFromComponent(component, data_path);
        if (parent?.isTable) {
            return 'The value is a table of rows (array of objects), where each row is a new instance of data values for the child components. ' + this.getParentToolDescription(parent) + ' All `data_path`(s) for the components within this table should contain the current row index (e.g. `dataGrid[0].a`, `dataGrid[0].b`, `dataGrid[1].b`, etc.).';
        }
        if (parent?.isForm) {
            return 'The value is a nested form submission in the format `{data: {...}}` where `{...}` is the values for the child components. ' + this.getParentToolDescription(parent) + ' All `data_path`(s) for the components within this nested form should be prefixed with `data` (e.g. `nestedForm.data.exampleField`).';
        }
        if (parent?.isContainer) {
            return 'The value is an object/map of nested component values in the format `{...}`. ' + this.getParentToolDescription(parent) + ' All `data_path`(s) for the components within this container should be prefixed with the container\'s `data_path` (e.g. `container.exampleField`).';
        }
        let rule = '';
        switch (component.type) {
            case 'tags':
                rule += 'The value can be any alphanumeric string, containing letters, numbers, but no white space characters or symbols. Multiple tags should be comma-separated.';
                break;
            case 'signature':
                rule += 'Have the user draw their signature. The value will be a base64-encoded PNG image string of that signature.';
                break;
            case 'textarea':
                rule += isRichText(component)
                    ? RICH_TEXT_RULE
                    : 'The value can be any alphanumeric string, containing letters, numbers, white space characters, and common symbols.';
                break;
            case 'textfield':
            case 'hidden':
                rule += 'The value can be any alphanumeric string, containing letters, numbers, white space characters, and common symbols.';
                break;
            case 'checkbox':
                rule += 'The value must be either boolean true (checked) or false (unchecked). A checkbox is checked if the user confirms the value. (e.g. "I agree to the terms and conditions" -> true)';
                break;
            case 'number':
                rule += 'The value must be a valid number.';
                break;
            case 'currency':
                rule += 'The value must be a valid currency amount (a number with up to two decimal places).';
                break;
            case 'password':
                rule += 'Do not allow the user to submit passwords.';
                break;
            case 'phoneNumber':
                rule += 'The value must be a valid phone number, containing only numbers, spaces, parentheses, dashes, and must follow the format defined in the "**Format**" section of that component.';
                break;
            case 'selectboxes':
            case 'select':
                if ((component as SelectComponent).dataSrc === 'url' || (component as SelectComponent).dataSrc === 'resource') {
                    rule += `You MUST first call the \`fetch_external_data\` tool with the \`field_path\` set to this component's \`data_path\` to retrieve the available options, then select ${this.isMultiple(component) ? 'one or more (as comma separated values)' : 'one'} of the returned options. Use the **value** (not the label) when setting this field's data.`;
                } else {
                    rule += `The value must be ${this.isMultiple(component) ? 'one or more (as comma separated values)' : 'one'} of the following options provided in the "**Options**" section of that component, formatted as " - Label (value)":`;
                    if (isCustomSelect(component)) {
                        rule += ' Send the value shown in parentheses, not the label: the form stores the matching option. These options depend on the data collected so far: to get them for that data, call the `get_field_info` tool with `form_data`.';
                    }
                }
                break;
            case 'radio':
                rule += `The value must be ${this.isMultiple(component) ? 'one or more (as comma separated values)' : 'one'} of the following options provided in the "**Options**" section of that component, formatted as " - Label (value)":`;
                break;
            case 'datetime':
                rule += 'The value must be a valid date and time string in the format provided by the **Format** section of that component.';
                break;
            case 'day':
                rule += 'The value must be a valid day string in the format provided by the **Format** section of that component.';
                break;
            case 'time':
                rule += 'The value must be a valid time string in the format provided by the **Format** section of that component.';
                break;
            case 'url':
                rule += 'The value must be a valid URL, starting with http:// or https://';
                break;
            case 'email':
                rule += 'The value must be a valid email address.';
                break;
            case 'datasource':
                rule += 'You MUST first call the `fetch_external_data` tool with the `field_path` set to this component\'s `data_path` to retrieve the external data. The value will be set automatically from the fetched data.';
                break;
            case 'survey':
                rule += 'The value is an object of question/value pairs based on the following survey configuration.\n';
                rule += '    **Keys**: The value `keys` will be the "value" property for each question in the survey configuration.';
                (component as any).questions.forEach((question: any, index: number) => {
                    rule += `\n      - **${question.label}** (${question.value}): ${question.tooltip || ''}`;
                });
                rule += '\n\n    **Values**: Only ONE of the the following values are allowed for each question.';
                (component as any).values.forEach((value: any) => {
                    rule += `\n      - **${value.label}** (${value.value})`;
                });
                break;
        }
        return rule;
    }

    /**
     * Determine if the component is a nested data components. For these components, the UAG treats them as 
     * separate data collection units where the agent will explicitely call out to collect data for these components.
     * 
     * @import { Component } from "@formio/core";
     * @param component { Component } - The component to check.
     * @returns { boolean } - True if the component is a nested data component, false otherwise.
     */
    isNestedComponent(component: Component): boolean {
        return !!(component as any).tree ||
            component.type === 'datagrid' ||
            component.type === 'editgrid' ||
            component.type === 'form';
    }

    /**
     * Determine if the component is a non-input component that should be skipped when collecting fields.
     * 
     * @import { Component } from "@formio/core";
     * @param component { Component } - The component to check.
     * @returns { boolean } - True if the component is an input component, false otherwise.
     */
    inputComponent(component: Component): boolean {
        const modelType = Utils.getModelType(component);
        if (component.input === false || component.type === 'button') {
            return false;
        }
        if (!component.type || modelType === 'none' || modelType === 'content') {
            return false;
        }
        return true;
    }

    getEmptyValue(component: Component) {
        const modelType = Utils.getModelType(component);
        switch (modelType) {
            case 'nestedArray':
                return [{}];
            case 'nestedDataArray':
                return [{ data: {} }];
            case 'dataObject':
                return { data: {} };
            case 'object':
            case 'map':
                return {};
            default:
                return null;
        }
    }

    /**
     * Override the process methods for the UAG.
     */
    override async process(
        submission: Submission,
        auth: AuthRequest,
        headers: any = {},
        findQuery: any = {},
        additional: any[] = []
    ) {
        // Leave out 'fetch', since the UAG handles it with the fetch_external_data tool, and
        // 'dereference', which expands a "Save as reference" select or a Data Table from the
        // database the UAG does not have: it would throw for every form with one.
        // First, the UAG's custom validation, which notices a custom validation the server
        // cannot run (one that needs the browser) instead of passing it silently. Last, the
        // check of select and radio values against their options, which Form.io makes only
        // when a form asks, and only for the values this saves over a stored submission.
        const stored = this.storedSubmissions?.get(submission);
        const processors = [
            customValidationProcessor(this.customValidationErrorMode()),
            ...Processors,
            ...additional,
            this.availableItemsValidation(stored)
        ].filter((p) => p.name !== 'fetch' && p.name !== 'dereference');

        // Return the processed submission data.
        const context = await super.process(submission, auth, headers, findQuery, processors as any[]);

        // Tell a submit that collects them (MCP tools) which custom validations were not checked.
        recordUncheckedValidations(uncheckedValidations(context.scope));

        // Filter the "required" validation since the UAG retrieves required fields separately.
        context.scope.errors = context.scope.errors.filter((error: any) => (error.ruleName !== 'required'));
        return context;
    }

    /** What a custom validation the server cannot run does: `config.customValidationErrors`, CUSTOM_VALIDATION_ERRORS, or `report`. */
    customValidationErrorMode() {
        return customValidationErrorMode((this.project as unknown as UAGProjectInterface | undefined)?.config);
    }

    /**
     * Prepare a submission for saving. An update saves over the stored submission, which is
     * loaded here (the request's handler loads it too, but does not pass it on) so that only
     * the values the update sets or changes are checked against their options.
     */
    override async preSave(submission: Submission, auth: AuthRequest, headers: any = {}, findQuery: any = {}): Promise<any> {
        const stored = submission._id ? await this.loadSubmission(String(submission._id), auth) : null;
        if (!stored) return super.preSave(submission, auth, headers, findQuery);
        this.storedSubmissions.set(submission, stored);
        try {
            return await super.preSave(submission, auth, headers, findQuery);
        }
        finally {
            this.storedSubmissions.delete(submission);
        }
    }

    /**
     * Get the relevant fields from the current form. This will return any non-nested input components whose
     * values have not already been set within the data model. This allows the agent to know what fields still need to be 
     * collected from the user, as well as provides a mechanism to break up large forms into smaller chunks of data collection
     * using the 'nested' components (datagrid, editgrid, nested form, etc.).
     * 
     * @import { Submission } from "@formio/core";
     * @import { AuthRequest } from "@formio/appserver";
     * @param submission { Submission } - The current submission data model.
     * @param authInfo { AuthRequest } - The current authentication information.
     * @param within { string | string[] } - Optional data path or array of data paths to limit the field extraction within.
     *  - If within is an array, then it works like "includes". 
     *  - If within is a string, then it is a single path to limit components within (non-inclusive).
     * @returns { Promise<FormFieldInfo> } - The extracted form field information.
     */
    async getFields(
        submission: Submission,
        authInfo: AuthRequest,
        within: string | string[] = ''
    ): Promise<FormFieldInfo> {
        const fieldInfo: FormFieldInfo = {
            rowIndex: -1,
            total: 0,
            totalRequired: 0,
            totalRequiredCollected: 0,
            errors: [],
            unchecked: [],
            required: { components: [], rules: {} },
            optional: { components: [], rules: {} }
        };
        const nestedPaths: string[] = [];
        // The nested forms among them, and those holding a required field without a value:
        // Form.io validates a nested form's fields whether or not the nested form is required.
        const nestedForms = new Set<string>();
        const incomplete = new Set<string>();
        const context = await this.process(submission, authInfo, null, null, [
            {
                name: 'getFields',
                shouldProcess: () => true,
                process: async (context: any) => {
                    const { component, path, value, data } = context;
                    if (this.isNestedComponent(component)) {
                        // For nested components, we need to always have a value so that the child components
                        // are added to the list of fields needing data. The value is checked on its own: given
                        // the whole data, isComponentDataEmpty() looks for the values of the children of a
                        // component within a nested form at the root ("address.data.street", not
                        // "person.data.address.data.street"), and finds them empty.
                        if (Utils.isComponentDataEmpty(component, { [component.key]: value }, component.key)) {
                            const emptyValue = this.getEmptyValue(component);
                            if (emptyValue !== null) {
                                set(data, path, emptyValue);
                            }
                        }
                        nestedPaths.push(path);
                        if (component.type === 'form') {
                            nestedForms.add(path);
                        }
                    }
                },
                postProcess: async (context: any) => {
                    const { component, path, value } = context;

                    // If the nested path IS the nested component, then pop it off the stack: its children are done.
                    if (nestedPaths[nestedPaths.length - 1] === path) {
                        nestedPaths.pop();
                    }

                    // The nested component this component is within (if any).
                    const nestedPath = nestedPaths.length ? nestedPaths[nestedPaths.length - 1] : null;
                    const inNested = !!nestedPath && isBelow(path, nestedPath);

                    // Whether this is a field to collect, required, and with a value. A nested form
                    // with a required field still to collect is required, and has no value yet.
                    const isField = this.inputComponent(component) && !component.scope?.conditionallyHidden;
                    const required = !!component.validate?.required || incomplete.has(path);
                    const emptyValue = this.getEmptyValue(component);
                    const hasValue = !incomplete.has(path) &&
                        (emptyValue === null ? componentHasValue(component, value) : !isEqual(value, emptyValue));
                    if (isField && required && !hasValue && inNested && nestedForms.has(nestedPath!)) {
                        incomplete.add(nestedPath!);
                    }

                    if (within) {
                        // If within is an array, then this works like "includes".
                        if (Array.isArray(within) && !within.includes(path)) {
                            return;
                        }
                        if (typeof within === 'string') {
                            // Only paths below `within`: "customerNotes" is not within "customer".
                            if (isBelow(path, within)) {
                                // The row of `within` itself, not of a table it sits in
                                // ("outer[0].inner[3].x" is row 3 of "outer[0].inner").
                                const indexMatch = path.slice(within.length).match(/^\[(\d+)\]/);
                                fieldInfo.rowIndex = indexMatch ? parseInt(indexMatch[1], 10) : 0;
                            }
                            else {
                                // If within is a string, then it is a single path to limit components within (non-inclusive).
                                return;
                            }
                            // A component within a nested component below `within` is collected with that one.
                            if (inNested && isBelow(nestedPath!, within)) {
                                return;
                            }
                        }
                    }
                    // If this is a component within the nested path, then skip it...
                    else if (inNested) {
                        return;
                    }

                    // Skip non-input components and conditionally hidden components.
                    if (!isField) {
                        return;
                    }

                    // Increment the total field count regardless of whether it has a value or not.
                    fieldInfo.total++;
                    if (required) {
                        fieldInfo.totalRequired++;
                    }

                    // If the value is not empty, then we can skip this field.
                    if (hasValue) {
                        if (required) {
                            fieldInfo.totalRequiredCollected++;
                        }
                        return;
                    }

                    // Add the component info to the appropriate list.
                    const criteria = required ? 'required' : 'optional';
                    // Rules are listed by type, but some depend on the component (its
                    // options source, multiple values, a survey's questions, a nested
                    // component's path): one that differs gets an entry of its own.
                    const rules = fieldInfo[criteria].rules;
                    const rule = this.getComponentValueRule(component, path);
                    const known = rules[component.type];
                    rules[(known === undefined || known === rule) ? component.type : `${component.type} (${path})`] = rule;
                    fieldInfo[criteria].components.push(this.getComponentInfo(component, path, context));
                }
            }
        ]);
        if (context.scope?.errors?.length) {
            fieldInfo.errors = this.convertToFormFieldErrors(interpolateErrors(context.scope.errors));
        }
        fieldInfo.unchecked = uncheckedValidations(context.scope);
        return fieldInfo;
    }

    /** Whether the chat cannot collect this component yet, so the person finishes it in the form. */
    isChatUnsupported(component: Component): boolean {
        if (CHAT_UNSUPPORTED.has(component.type)) return true;
        const dataSrc = (component as SelectComponent).dataSrc;
        if (component.type === 'select' && (dataSrc === 'url' || dataSrc === 'resource')) return true;
        if ((component as any).tree && component.type !== 'container') return true;
        return ['nestedArray', 'nestedDataArray', 'dataObject', 'map'].includes(Utils.getModelType(component));
    }

    /** Data paths of the fields a task fills: its decision and value fields, not its inputs. */
    taskOwnedPaths(): Set<string> {
        const owned = new Set<string>();
        for (const task of Object.values(this.uagFields || {})) {
            Object.keys(task.components || {}).forEach((path) => owned.add(path));
        }
        return owned;
    }

    /**
     * The fields a chat may collect on this data: visible input fields that a
     * person may enter, filled or not, with the rules the MCP tools give
     * agents. Fields a task fills (and `uagAuthoritative` ones), hidden,
     * disabled and calculated fields are left out; components the chat
     * cannot collect yet are listed in `unsupported`, and their children are
     * not visited.
     */
    async chatFields(submission: Submission, authInfo: AuthRequest): Promise<ChatFields> {
        const result: ChatFields = { fields: [], unsupported: [], errors: [] };
        const owned = this.taskOwnedPaths();
        const skipped: string[] = [];
        const within = (path: string, parent: string) => path.startsWith(`${parent}.`) || path.startsWith(`${parent}[`);
        const context = await this.process(submission, authInfo, null, null, [
            {
                name: 'chatFields',
                shouldProcess: () => true,
                process: async (context: any) => {
                    const { component, path } = context;
                    if (this.isChatUnsupported(component) && !skipped.some((parent) => within(path, parent))) {
                        skipped.push(path);
                    }
                },
                postProcess: async (context: any) => {
                    const { component, path, value } = context;
                    if (skipped.some((parent) => within(path, parent))) return;
                    if (skipped[skipped.length - 1] === path) skipped.pop();
                    if (!this.inputComponent(component) || component.type === 'container') return;
                    // A field inside a hidden panel or container is only marked `intentionallyHidden`.
                    if (component.scope?.conditionallyHidden || component.scope?.intentionallyHidden || component.hidden || component.type === 'hidden') return;
                    const required = !!component.validate?.required;
                    const empty = !componentHasValue(component, value);
                    if (this.isChatUnsupported(component)) {
                        result.unsupported.push({ path, label: component.label || component.key || path, required, empty });
                        return;
                    }
                    if (component.disabled || component.persistent === false || (component.persistent as any) === 'client-only') return;
                    if (component.calculateValue && !component.allowCalculateOverride) return;
                    if (owned.has(path) || flagOn(component.properties?.uagAuthoritative)) return;
                    // A chat writes the values it collects into the form in the browser: a custom
                    // select that stores whole items (it has no value property) is left to the form.
                    if (isCustomSelect(component) && !component.valueProperty
                        && this.customSelectOptions(component, context)?.some((option) => isObjectLike(option.stored))) {
                        result.unsupported.push({ path, label: component.label || component.key || path, required, empty });
                        return;
                    }
                    result.fields.push({
                        ...this.getComponentInfo(component, path, context),
                        rule: this.getComponentValueRule(component, path),
                        required,
                        empty,
                        value
                    });
                }
            }
        ]);
        if (context.scope?.errors?.length) {
            result.errors = this.convertToFormFieldErrors(interpolateErrors(context.scope.errors));
        }
        return result;
    }

    /**
     * Return the component at the specified data path.
     * @param path { string } - The data path of the component to retrieve.
     * @returns { Component | undefined } - The component at the specified path, or undefined if not found.
     */
    getComponent(path: string): Component | undefined {
        return Utils.getComponent(this.expandedForm.components, path);
    }

    /**
     * Convert a list of InterpolatedErrors into FormFieldErrors.
     * @param errors 
     * @returns 
     */
    convertToFormFieldErrors(errors: InterpolatedError[]): FormFieldError[] {
        return errors.map((error) => {
            return {
                label: error.context?.label || 'Field',
                path: error.context?.path,
                error: error.message || 'Unknown validation error'
            };
        });
    }

    /**
     * Perform a validation process on the collected form data.
     * @param data 
     * @param auth 
     * @returns 
     */
    async validateData(
        submission: Submission,
        auth: AuthRequest
    ): Promise<FormFieldError[]> {
        return this.convertToFormFieldErrors(await this.validate(submission, auth));
    }

    convertToSubmission(data?: Record<string, any>): Submission {
        const submission: any = { data: {} };
        for (let [path, value] of Object.entries(data || {})) {
            const comp = this.getComponent(path);
            if (value && comp?.type === 'selectboxes' && typeof value === 'string') {
                value = value.split(',').reduce((obj: any, v: string) => {
                    obj[v.trim()] = true;
                    return obj;
                }, {});
            }
            else if (value && this.isMultiple(comp) && typeof value === 'string') {
                value = value.split(',').map((v: string) => v.trim());
            }
            set(submission.data, path, this.normalizeWrittenValue(path, value));
        }
        return submission as Submission;
    }

    formatData(data: DataObject = {}): UAGData {
        const uagData: UAGData = [];
        let prefix = '';
        let withinUAG = false;
        Utils.eachComponentData(this.expandedForm?.components || [], data, (component, data, row, path) => {
            let value = get(data, path);
            if (component.key === 'uag' || withinUAG) {
                withinUAG = true;
                return true;
            }
            if (this.isNestedComponent(component)) {
                uagData.push({
                    prefix,
                    path,
                    label: component.label || component.key || path,
                    value: ''
                });
                prefix += '  ';
            }
            else if (this.inputComponent(component) && componentHasValue(component, value)) {
                const modelType = Utils.getModelType(component);
                if (isBinaryComponent(component)) {
                    // Files and signatures are described, never inlined: a base64 upload would fill the context.
                    const described = describeBinary(component, value);
                    value = isObjectLike(described) ? JSON.stringify(described) : described;
                }
                else if (isObjectLike(value)) {
                    value = JSON.stringify(value);
                }
                else if (modelType === 'string' && isString(value)) {
                    const editor = (component as TextAreaComponent).editor;
                    if (editor === 'ckeditor' || editor === 'quill') {
                        value = this.htmlToMarkdown(value);
                    }
                    else {
                        value = `"${value.trim()}"`;
                    }
                }
                uagData.push({
                    prefix,
                    path,
                    label: component.label || component.key || path,
                    value
                });
            }
        }, false, false, undefined, undefined, undefined, (component, data) => {
            if (this.isNestedComponent(component)) {
                prefix = prefix.slice(0, -2);
            }
            if (component.key === 'uag' || withinUAG) {
                withinUAG = false;
            }
        });
        return uagData;
    }

    formatSubmission(submission: Submission): UAGSubmission {
        return {
            _id: submission._id,
            data: this.formatData(submission.data),
            created: submission.created,
            modified: submission.modified
        };
    }

    /** The form's name in Agentic Formflow responses and messages. */
    get formflowName(): string {
        return this.uag?.name || this.form?.name || '';
    }

    /** The form's tasks, for Agentic Formflow. */
    formflowTasks(): Record<string, FormflowTask> {
        return this.uagFields || {};
    }

    /** The submission's values in form order with their labels, for Agentic Formflow. */
    formflowLabeledData(data: DataObject = {}): { path: string; label: string }[] {
        return this.formatData(data).map(({ path, label }) => ({ path, label }));
    }

    /**
     * A value an agent engine generated, before it is checked and written: HTML
     * for a rich text field is reduced to the markup its editor keeps.
     */
    formflowNormalizeValue(component: Component, value: any): any {
        return isRichText(component) && typeof value === 'string' ? sanitizeRichText(value) : value;
    }

    /**
     * A value an MCP client writes at a data path (collect_field_data,
     * confirm_form_submission, submit_completed_form, submission_update), as
     * an engine's is: HTML for a rich text field is reduced to the markup its
     * editor keeps. Row indices are ignored to find the component.
     */
    normalizeWrittenValue(path: string, value: any): any {
        const component = this.getComponent(String(path).replace(/\[\d+\]/g, ''));
        return component ? this.formflowNormalizeValue(component, value) : value;
    }

    htmlToMarkdown(html: string): string {
        return NodeHtmlMarkdown.translate(html, {
            bulletMarker: '-',
            emDelimiter: '*',
            strongDelimiter: '**',
            indent: '  '
        });
    }
}