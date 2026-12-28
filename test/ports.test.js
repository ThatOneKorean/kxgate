import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRenameForm, validPortName, PortRenameError } from '../src/kx/ports.js';

// A minimal stand-in for the device's port_edit.asp (not the real page).
function page({ id = 'P_1', number = 3, extra = '', type = 'kvm', dos = false } = {}) {
  return `<script>var port_type = '${type}'; initPowerAssociation(); initPowerAssociation(); usbProfileItem(); initOutletNames();</script>
<form action="port_edit.asp" method="POST">
<input type="hidden" name="_port_id" value="${id}">
<input type="hidden" name="_port_number" value="${number}">
<input type="hidden" name="_port_subtype" value="DCIM">
<input type="text" name="FV_0_portedit" value="Old">
<input type="checkbox" name="dos_mode" value="yes"${dos ? ' checked' : ''}>
${extra}
</form>`;
}
const port = { id: 'P_1', number: 3, connection: '' };

test('port names: 1–32 printable ASCII characters, no outer spaces', () => {
  assert.ok(validPortName('Web server 01'));
  assert.ok(validPortName('x'.repeat(32)));
  for (const bad of ['', 'x'.repeat(33), ' lead', 'trail ', 'naïve', 'tab\there', 'line\nbreak', 7])
    assert.equal(validPortName(bad), false, bad);
});

test('builds the form the device page sends for a standard port', () => {
  const body = new URLSearchParams(buildRenameForm(page(), port, 'New & name'));
  assert.equal(body.get('FV_0_portedit'), 'New & name');
  assert.equal(body.get('_port_id'), 'P_1');
  assert.equal(body.get('_port_number'), '3');
  assert.equal(body.get('_port_subtype'), 'DCIM');
  assert.equal(body.get('blade_slot_16'), 'Blade_Chassis_Port3_Slot16');
  assert.equal(body.get('kvm_switch_slot_32'), 'KVM_Switch_Port3_Target32');
  assert.equal(body.get('_power_outlet_4'), 'none');
  assert.equal(body.get('action_apply'), 'OK');
  assert.equal(body.has('dos_mode'), false);
  assert.equal(body.has('url_A_name'), false);
  assert.equal([...body.keys()][0], 'standard_kvm_port');
  assert.equal(new URLSearchParams(buildRenameForm(page({ dos: true }), port, 'n')).get('dos_mode'), 'yes');
});

test('refuses anything it cannot rename safely', () => {
  const cases = [
    [page(), port, 'x'.repeat(33)],
    [page({ id: 'P_2' }), port, 'ok'],
    [page({ number: 4 }), port, 'ok'],
    [page({ type: 'blade' }), port, 'ok'],
    [page({ extra: "<script>initPowerAssociation('PS1', 2);</script>" }), port, 'ok'],
    [page({ extra: '<select name="_profiles_selected"></select>' }), port, 'ok'],
    [page({ extra: '<input name="something_new" value="1">' }), port, 'ok'],
    ['<html>Session expired</html>', port, 'ok'],
  ];
  for (const [p, pt, n] of cases) assert.throws(() => buildRenameForm(p, pt, n), PortRenameError);
});
