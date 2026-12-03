import { AsyncLocalStorage } from 'async_hooks';
import { evaluate, FieldError } from '@formio/core';
import { isEmpty, isObjectLike, isPlainObject } from 'lodash';
const debug = require('debug')('formio:uag:customValidation');

/**
 * What the UAG does when a field's custom validation (`validate.custom`) cannot
 * be run on the server, for instance because it calls the renderer's component
 * instance (`instance.checkCode()`) or the browser, which the server does not have.
 *
 * - `report` (the default): the value is accepted, as Form.io accepts it, and the
 *   MCP tool response tells the agent that the field's custom validation was not checked.
 * - `invalid`: the field is invalid, with a message saying its validation could
 *   not be run on the server, so the agent cannot submit a value nothing checked.
 */
export type CustomValidationErrorMode = 'report' | 'invalid';

/** A field whose custom validation could not be run on the server. */
export type UncheckedValidation = {
    label: string;
    path: string;
    error: string;
};

/** Where the failures of one processing run are kept, on the processor scope all components share. */
const SCOPE_KEY = 'uagUncheckedValidations';

/** The property the guarded code returns when the custom validation threw. */
const ERROR_KEY = '__uagCustomValidationError';

/**
 * The mode set by `config.customValidationErrors`, then CUSTOM_VALIDATION_ERRORS,
 * then `report`. Any other value is `report`.
 */
export function customValidationErrorMode(config?: { customValidationErrors?: string }): CustomValidationErrorMode {
    const value = String(config?.customValidationErrors ?? process.env.CUSTOM_VALIDATION_ERRORS ?? '').trim().toLowerCase();
    return value === 'invalid' ? 'invalid' : 'report';
}

/**
 * Wraps a custom validation so that an error it throws comes back as a value,
 * instead of being logged and swallowed by the evaluator (which returns null,
 * and Form.io reads null as valid). A validation that sets nothing (or null)
 * comes back as `true`, which Form.io reads the same way, so a null result
 * means the evaluator could not run the code at all (a syntax error).
 *
 * The evaluator appends `return valid` (or `valid`, in the isolated VM), so the
 * code ends with a statement on its own line.
 */
export function guardCustomValidation(code: string): string {
    return `try {\n${code}\n} catch (uagCustomValidationError) {\n` +
        `  valid = { ${ERROR_KEY}: String((uagCustomValidationError && uagCustomValidationError.message) || uagCustomValidationError) };\n` +
        `}\nif (valid === undefined || valid === null) {\n  valid = true;\n}\n`;
}

/** Whether a value is empty: a custom validation of an empty value has nothing to check. */
function emptyValue(value: any): boolean {
    return value === undefined || value === null || value === '' || (isObjectLike(value) && isEmpty(value));
}

/** The failure's text, safe to show and to interpolate (no `{{ }}`), at most 200 characters. */
function failureText(text: string): string {
    const clean = String(text || '').replace(/[{}]/g, '').trim();
    return clean.length > 200 ? `${clean.slice(0, 197)}...` : clean;
}

/**
 * The `validateCustom` rule as the UAG runs it: as @formio/core's, except that
 * a custom validation that cannot be run on the server is recorded on the
 * processor scope and, in `invalid` mode, makes the field invalid.
 */
export function uagValidateCustomRule(original: any, mode: CustomValidationErrorMode) {
    const processSync = (context: any): FieldError | null => {
        const { component, index, instance, value, data, row, scope } = context;
        const code = component?.validate?.custom;
        // JSON Logic: as Form.io runs it.
        if (typeof code !== 'string' || !code.trim()) {
            return original.processSync(context);
        }
        // As @formio/core's rule evaluates it, with the code guarded.
        const validationContext = instance?.evalContext ? instance.evalContext() : context;
        const result = evaluate(guardCustomValidation(code), validationContext, 'valid', true, (evalContext: any) => {
            evalContext.component = component;
            evalContext.data = data;
            evalContext.row = row;
            evalContext.rowIndex = typeof index === 'number' ? index : evalContext.rowIndex;
            evalContext.instance = instance;
            evalContext.valid = true;
            evalContext.input = value;
        });
        let failure: string | null = null;
        if (result === null) {
            failure = 'the server could not run it';
        }
        else if (isPlainObject(result) && ERROR_KEY in result) {
            failure = failureText(result[ERROR_KEY]) || 'it threw an error';
        }
        if (failure === null) {
            if (result === true || result === undefined) return null;
            return new FieldError(typeof result === 'string' ? result : 'custom', { ...context, hasLabel: false, setting: code }, 'custom');
        }
        if (emptyValue(value)) return null;
        const label = component.label || component.key || context.path;
        debug(`The custom validation of ${context.path} could not be run on the server: ${failure}`);
        if (scope) {
            scope[SCOPE_KEY] = scope[SCOPE_KEY] || [];
            scope[SCOPE_KEY].push({ label, path: context.path, error: failure } as UncheckedValidation);
        }
        if (mode !== 'invalid') return null;
        const error = new FieldError('customUnchecked', { ...context, hasLabel: false, setting: code }, 'customUnchecked');
        // The form's own message (`validate.customMessage`) would say the value is wrong: say why instead.
        error.errorKeyOrMessage = `The custom validation of ${failureText(label)} could not be run on the server (${failure}), ` +
            'so this value cannot be accepted. A different value will not help: the validation probably needs the browser, ' +
            "so the form must be completed on its web page, or its validation changed by the form's owner.";
        return error;
    };
    return {
        ...original,
        process: async (context: any) => processSync(context),
        processSync,
    };
}

/**
 * A processor, listed before the others, that has each component validated
 * with the UAG's `validateCustom` rule: validation reads its rules from each
 * component's context, so this replaces the rule there, before `validate` runs.
 */
export function customValidationProcessor(mode: CustomValidationErrorMode) {
    let source: any[] | null = null;
    let replaced: any[] = [];
    const swap = (context: any) => {
        if (!context.component?.validate?.custom || !Array.isArray(context.rules)) return;
        if (context.rules !== source) {
            source = context.rules;
            replaced = context.rules.map((rule: any) => rule?.name === 'validateCustom' ? uagValidateCustomRule(rule, mode) : rule);
        }
        context.rules = replaced;
    };
    return {
        name: 'uagCustomValidation',
        shouldProcess: () => true,
        postProcess: async (context: any) => swap(context),
        postProcessSync: swap,
    };
}

/** The fields of a processing run whose custom validation could not be run, once each. */
export function uncheckedValidations(scope: any): UncheckedValidation[] {
    const seen = new Set<string>();
    return ((scope?.[SCOPE_KEY] || []) as UncheckedValidation[]).filter((item) => {
        if (seen.has(item.path)) return false;
        seen.add(item.path);
        return true;
    });
}

const collector = new AsyncLocalStorage<UncheckedValidation[]>();

/**
 * Runs `work` (a submit, which validates inside the submission handlers),
 * collecting the fields whose custom validation every processing run inside it
 * could not run.
 */
export async function collectUncheckedValidations<T>(work: () => Promise<T>): Promise<{ result: T; unchecked: UncheckedValidation[] }> {
    const unchecked: UncheckedValidation[] = [];
    const result = await collector.run(unchecked, work);
    return { result, unchecked: uncheckedValidations({ [SCOPE_KEY]: unchecked }) };
}

/** Adds a processing run's failures to the collection `work` runs in, if any. */
export function recordUncheckedValidations(items: UncheckedValidation[]): void {
    if (items.length) collector.getStore()?.push(...items);
}
