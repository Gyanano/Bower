import { Checkbox, type CheckboxProps, Switch, type SwitchProps } from "@/components/ui/switch";

export type SmoothSwitchProps = SwitchProps;
export type SmoothCheckboxProps = CheckboxProps;

export function SmoothSwitch(props: SmoothSwitchProps) {
  return <Switch {...props} />;
}

export function SmoothCheckbox(props: SmoothCheckboxProps) {
  return <Checkbox {...props} />;
}
