// Adapted from the Better Auth UI shadcn registry (radix-nova/auth).
import {
  getFormFieldErrors,
  normalizeAuthFormServerError,
} from "@better-auth-ui/core";
import { createFormHook, createFormHookContexts } from "@tanstack/react-form";
import type { AnyFormApi } from "@tanstack/react-form";
import { useHydrated } from "@tanstack/react-router";
import { LoaderCircle } from "lucide-react";
import { useRef } from "react";
import type { ComponentProps, SubmitEvent, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const { fieldContext, formContext, useFieldContext, useFormContext } =
  createFormHookContexts();

const DEFAULT_AUTH_FORM_SERVER_ERROR = "Unable to submit this form. Try again.";

function focusFirstInvalidAuthFormControl(form: HTMLFormElement) {
  requestAnimationFrame(() => {
    form
      .querySelector<HTMLElement>(
        '[aria-invalid="true"]:not([disabled]), :invalid:not([disabled])'
      )
      ?.focus();
  });
}

function AuthFormFieldError({ id }: { id?: string }) {
  const field = useFieldContext<unknown>();
  const isInvalid = field.state.meta.isTouched && !field.state.meta.isValid;

  if (!isInvalid) {
    return null;
  }

  const errors = getFormFieldErrors(field.state.meta.errors);

  return errors.length > 0 ? <FieldError id={id} errors={errors} /> : null;
}

function AuthFormServerError() {
  const form = useFormContext();

  return (
    <form.Subscribe selector={(state): unknown => state.errorMap.onServer}>
      {(error) => {
        const formError =
          error !== null && typeof error === "object" && "form" in error
            ? error.form
            : error;
        const errors = getFormFieldErrors([formError]);
        return errors.length > 0 ? <FieldError errors={errors} /> : null;
      }}
    </form.Subscribe>
  );
}

function setAuthFormServerError(
  form: AnyFormApi,
  error: unknown,
  fallbackMessage: string
) {
  const normalized = normalizeAuthFormServerError(error, fallbackMessage);
  form.setErrorMap({
    onServer: {
      fields: normalized.fields ?? {},
      form: normalized.form,
    },
  });
}

function clearAuthFormServerError(form: AnyFormApi) {
  form.setErrorMap({ onServer: { fields: {} } });
}

function clearAuthFormFieldServerError(form: AnyFormApi, fieldName: string) {
  form.setErrorMap({ onServer: undefined });
  if (!fieldName) {
    return;
  }

  const fieldMeta = form.getFieldMeta(fieldName as never);
  if (!fieldMeta?.errorMap.onServer) {
    return;
  }

  form.setFieldMeta(fieldName as never, (current = fieldMeta) => ({
    ...current,
    errorMap: { ...current.errorMap, onServer: undefined },
    errorSourceMap: { ...current.errorSourceMap, onServer: undefined },
  }));
}

export async function runAuthFormAction(
  form: AnyFormApi,
  action: () => Promise<unknown>,
  serverErrorMessage = DEFAULT_AUTH_FORM_SERVER_ERROR
) {
  clearAuthFormServerError(form);
  try {
    await action();
    return true;
  } catch (error) {
    if (!form.state.errorMap.onServer) {
      setAuthFormServerError(form, error, serverErrorMessage);
    }
    return false;
  }
}

async function submitAuthForm(
  form: AnyFormApi,
  serverErrorMessage = DEFAULT_AUTH_FORM_SERVER_ERROR
) {
  clearAuthFormServerError(form);
  try {
    await form.handleSubmit();
    return form.state.isValid;
  } catch (error) {
    if (!form.state.errorMap.onServer) {
      setAuthFormServerError(form, error, serverErrorMessage);
    }
    return false;
  }
}

type AuthFormRootProps = Omit<ComponentProps<"form">, "onSubmit"> & {
  onBeforeSubmit?: () => void;
  serverErrorMessage?: string;
};

function AuthFormRoot({
  children,
  onBeforeSubmit,
  onInput,
  serverErrorMessage = DEFAULT_AUTH_FORM_SERVER_ERROR,
  ...props
}: AuthFormRootProps) {
  const form = useFormContext();
  const submittingRef = useRef(false);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current || form.state.isSubmitting) {
      return;
    }

    const formElement = event.currentTarget;
    onBeforeSubmit?.();
    submittingRef.current = true;
    try {
      const isValid = await submitAuthForm(form, serverErrorMessage);
      if (!isValid) {
        focusFirstInvalidAuthFormControl(formElement);
      }
    } finally {
      submittingRef.current = false;
    }
  }

  // POST so a submit that beats hydration never puts credentials in the URL.
  return (
    <form
      {...props}
      method="post"
      onInvalid={(event) =>
        focusFirstInvalidAuthFormControl(event.currentTarget)
      }
      onInput={(event) => {
        const { target } = event;
        const fieldName =
          target instanceof HTMLInputElement ||
          target instanceof HTMLSelectElement ||
          target instanceof HTMLTextAreaElement
            ? target.name
            : "";
        clearAuthFormFieldServerError(form, fieldName);
        onInput?.(event);
      }}
      onSubmit={submit}
    >
      {children}
    </form>
  );
}

type AuthFormTextFieldProps = Omit<
  ComponentProps<typeof Input>,
  "name" | "onBlur" | "onChange" | "value"
> & {
  description?: string;
  label: ReactNode;
};

function AuthFormTextField({
  description,
  id,
  label,
  ...props
}: AuthFormTextFieldProps) {
  const field = useFieldContext<string>();
  const form = useFormContext();
  const isInvalid = isAuthFormFieldInvalid(field.state.meta);
  const inputId = id ?? field.name;

  return (
    <Field data-invalid={isInvalid}>
      <Label htmlFor={inputId}>{label}</Label>
      <Input
        {...props}
        aria-busy={field.state.meta.isValidating || undefined}
        aria-invalid={isInvalid}
        id={inputId}
        name={field.name}
        onBlur={field.handleBlur}
        onChange={(event) => {
          clearAuthFormFieldServerError(form, field.name);
          field.handleChange(event.target.value);
        }}
        value={field.state.value}
      />
      {description && <FieldDescription>{description}</FieldDescription>}
      <AuthFormFieldError />
    </Field>
  );
}

function AuthFormSubmitButton({
  children,
  disabled,
  ...props
}: ComponentProps<typeof Button>) {
  const form = useFormContext();
  // Before hydration a click would submit natively and reload the page.
  const hydrated = useHydrated();

  return (
    <form.Subscribe selector={(state) => state.isSubmitting}>
      {(isSubmitting) => (
        <Button
          {...props}
          aria-busy={isSubmitting}
          disabled={disabled || isSubmitting || !hydrated}
          type="submit"
        >
          {isSubmitting && (
            <LoaderCircle aria-hidden="true" className="animate-spin" />
          )}
          {children}
        </Button>
      )}
    </form.Subscribe>
  );
}

export const { useAppForm: useAuthForm } = createFormHook({
  fieldComponents: {
    AuthFormFieldError,
    AuthFormTextField,
  },
  fieldContext,
  formComponents: {
    AuthFormRoot,
    AuthFormServerError,
    AuthFormSubmitButton,
  },
  formContext,
});

function isAuthFormFieldInvalid({
  isTouched,
  isValid,
}: {
  isTouched: boolean;
  isValid: boolean;
}) {
  return isTouched && !isValid;
}
