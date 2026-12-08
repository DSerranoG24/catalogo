import CloseAccountForm from "@/components/auth/CloseAccountForm";
import SettingsHeader, { settingsShell } from "@/components/business/SettingsHeader";
import { heading, panel } from "@/components/store/ui";

export default function AccountSettingsPage() {
  return <main className={settingsShell}><SettingsHeader current="Cuenta" />
    <section aria-labelledby="close-account-title" className={`${panel} max-w-3xl`}><h2 id="close-account-title" className={heading}>Cerrar cuenta</h2><CloseAccountForm /></section></main>;
}
