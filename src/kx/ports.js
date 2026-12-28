// Renaming KVM ports (targets) through the KX II web interface.
//
// The device's own page (port_edit.asp) is a large form that also carries
// the port type, blade-chassis and KVM-switch settings, power-outlet links and
// USB profiles. The browser always resends all of it, so a rename must too, or
// it could reset those settings.
//
// For a standard KVM port with no outlets and no USB profiles, every field
// apart from the name, the port id and the port number is a fixed default (with
// the port number filled in). The request below reproduces, field for field
// and in order, what the device's page sends when you press OK; this was
// checked against captures from a Dominion LX (firmware 2.7.0.5).
//
// Anything else (blade chassis, KVM switch, linked power outlets, USB
// profiles, or a page with fields this code doesn't know) is refused, so a
// rename can never change settings it doesn't understand.

export const MAX_PORT_NAME = 32;

/** Field names that appear on a standard port's edit page. */
const KNOWN_FIELDS = new Set(
  (
    'FV_0_portedit __templates__ _chassis_reseted _num_outlets _outlet_name_new_ _outlet_portid_ _port_connection _port_id ' +
    '_port_number _port_subtype _port_type _power_outlet_ _power_outlet_1 _power_outlet_2 _power_outlet_3 _power_outlet_4 ' +
    '_power_strip_ _power_strip_1 _power_strip_2 _power_strip_3 _power_strip_4 _preferred_profile _ps2_use_international_sc3 ' +
    '_usb_profiles action_apply admin_password admin_port_number admin_primary_address admin_username ' +
    'blade_auto_discovery_enabled blade_auto_discovery_possible blade_default_name_flag blade_hotkey_code blade_hotkey_key ' +
    'blade_max_num_slots blade_pwr_op_support blade_type blade_vm_support btn_auto_discovery cancel chassis_list ' +
    'chk_blade_auto_discovery deselectall dos_mode hotKeySequence kvmSwitchHotKeySequence kvm_deselectall kvm_selectall ' +
    'kvm_switch_list kvm_switch_slots selectall slots standard_kvm_port submenudiv submenufr'
  ).split(' '),
);
for (const p of ['', 'kvm_switch_']) {
  for (const l of 'ABCD') {
    for (const f of ['address', 'chk', 'name', 'password', 'password_field', 'username', 'username_field']) {
      KNOWN_FIELDS.add(`url_${p}${l}_${f}`);
    }
  }
}

export class PortRenameError extends Error {}

function hidden(page, name) {
  const m = new RegExp(`<input type="hidden" name="${name}" value="([^"]*)">`).exec(page);
  return m ? m[1] : null;
}

function count(page, s) {
  return page.split(s).length - 1;
}

function checked(page, name) {
  const m = new RegExp(`<input type="checkbox" name="${name}"[^>]*>`).exec(page);
  return !!m && /\schecked\b/i.test(m[0]);
}

/** Printable ASCII only: that is what the device's form reliably accepts. */
export function validPortName(name) {
  return (
    typeof name === 'string' && name.length >= 1 && name.length <= MAX_PORT_NAME && /^[\x20-\x7e]+$/.test(name) && name.trim() === name
  );
}

/**
 * Check the device's edit page for this port and build the form body that
 * renames it. Throws PortRenameError when the port isn't a plain KVM port.
 */
export function buildRenameForm(page, port, name) {
  if (!validPortName(name)) {
    throw new PortRenameError(
      `Use 1–${MAX_PORT_NAME} printable characters (letters, digits, spaces, punctuation), without leading or trailing spaces`,
    );
  }
  if (!/<form action="port_edit\.asp" method="POST"/.test(page)) throw new PortRenameError('The KVM did not return its port settings page');

  const id = hidden(page, '_port_id');
  const number = hidden(page, '_port_number');
  const subtype = hidden(page, '_port_subtype');
  if (id !== String(port.id) || number !== String(port.number) || subtype == null) {
    throw new PortRenameError('The KVM returned settings for a different port');
  }

  const unsupported = [];
  if (!/var port_type = 'kvm';/.test(page)) unsupported.push('it is not a standard KVM port');
  if (/initPowerAssociation\('/.test(page) || count(page, 'initPowerAssociation(') > 2) unsupported.push('it has power outlets linked');
  if (count(page, 'usbProfileItem(') > 1 || /_profiles_selected"/.test(page)) unsupported.push('it has USB profiles');
  if (count(page, 'initOutletNames()') > 1) unsupported.push('it is a power strip');
  const unknown = [...new Set([...page.matchAll(/name=['"]([A-Za-z0-9_]+)['"]/g)].map((m) => m[1]))].filter((f) => !KNOWN_FIELDS.has(f));
  if (unknown.length) unsupported.push(`its settings page has fields KXGate doesn't know (${unknown.slice(0, 5).join(', ')})`);
  if (unsupported.length) {
    throw new PortRenameError(`KXGate can't rename this port safely: ${unsupported.join('; ')}. Rename it in the KVM's own web interface.`);
  }

  const n = number;
  const f = [
    ['standard_kvm_port', 'kvm'],
    ['FV_0_portedit', name],
    ['_port_id', id],
    ['_port_subtype', subtype],
    ['_port_number', n],
    ['_port_connection', port.connection ?? ''],
    ['_port_type', 'kvm'],
    ['_usb_profiles', ''],
    ['chassis_list', '6'],
    ['blade_type', 'generic'],
    ['blade_max_num_slots', '16'],
    ['blade_auto_discovery_possible', '0'],
    ['blade_auto_discovery_enabled', '0'],
    ['blade_vm_support', '0'],
    ['blade_pwr_op_support', '0'],
    ['blade_hotkey_code', 'NUM_LOCK-NUM_LOCK'],
    ['blade_hotkey_key', 'NumLock + NumLock + SlotNumber'],
    ['_chassis_reseted', '0'],
    ['blade_default_name_flag', '1'],
    ['hotKeySequence', 'NUM_LOCK-NUM_LOCK'],
    ['slots', '16'],
  ];
  for (let i = 1; i <= 16; i++) f.push([`blade_slot_${i}`, `Blade_Chassis_Port${n}_Slot${i}`]);
  const url = (prefix, letter, name) => {
    if (name !== null) f.push([`${prefix}${letter}_name`, name]);
    for (const k of ['address', 'username', 'password', 'username_field', 'password_field']) f.push([`${prefix}${letter}_${k}`, '']);
  };
  url('url_', 'A', null); // the page has no name field for URL A
  for (const l of 'BCD') url('url_', l, `Blade_Chassis_Port${n}_URL_${l}`);
  f.push(['kvm_switch_list', '1'], ['kvmSwitchHotKeySequence', 'NUM_LOCK-NUM_LOCK'], ['kvm_switch_slots', '32']);
  for (let i = 1; i <= 32; i++) f.push([`kvm_switch_slot_${i}`, `KVM_Switch_Port${n}_Target${i}`]);
  for (const l of 'ABCD') url('url_kvm_switch_', l, `KVM_Switch_Port${n}_URL_${l}`);
  for (let i = 1; i <= 4; i++) f.push([`_power_strip_${i}`, 'none'], [`_power_outlet_${i}`, 'none']);
  // Checkboxes are only sent when ticked, as a browser does.
  if (checked(page, 'dos_mode')) f.push(['dos_mode', 'yes']);
  if (checked(page, '_ps2_use_international_sc3')) f.push(['_ps2_use_international_sc3', 'yes']);
  f.push(['action_apply', 'OK'], ['__templates__', ' portedit applytootherports applytootherportsres']);
  return new URLSearchParams(f).toString();
}
