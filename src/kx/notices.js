// Notification texts for RFB message type 3, keyed by code (from the device protocol).
export const NOTICES = {
  0x10000001: 'Permission denied to perform this operation. Contact your system administrator.',
  0x10000002: 'Access denied. Your account is currently disabled. Contact your system administrator.',
  0x10000003: 'Authentication failed. Please check your user name and password; then try again.',
  0x10010004: 'Virtual Media mounting on the Port denied. VM Share Mode is set to OFF. Contact your system administrator.',
  0x10010005: 'Virtual Media mounting on the Port failed. There is an unexpected communication error. Please try again later.',
  0x10010006: 'Virtual Media mounting on the Port failed. The selected mass storage device is already in use.',
  0x10010007:
    'Virtual Media mounting on the Port failed. Permission to mount the image onto the target is denied. Contact your system administrator.',
  0x10010008: 'A VM connection is currently in use. Please try again later.',
  0x10010001: 'Maximum number of virtual media connections reached on the Port. Please try again later.',
  0x10010002:
    'Virtual Media mounting on the Port failed. Unable to connect to the File Server  or incorrect File Server user name and password. Contact your system administrator.',
  0x10010003: 'Virtual Media mounting on the Port failed. Connection denied by File Server. Contact your system administrator.',
  0x10020001: 'Exclusive access is active. Contact your system administrator.',
  0x10020002: 'Connection to the Port denied. Contact your system administrator.',
  0x10020003: 'Maximum number of users are already connected to this port. Please try again later.',
  0x10020004: 'Connecting to the Port failed. This may be due to switching failure or could not detect video. Please try again later.',
  0x10020005: 'Maximum number of KVM connections has exceeded. Please try again later.',
  0x10020006: 'Connection to the port denied. Virtual Media connection is active and VM Share Mode is set to OFF. Please try again later.',
  0x11020009:
    'WARNING: Your CIM has older firmware. Some of the newer features may not work. Please upgrade your CIM to a newer firmware to take advantage of new features. Please refer to user manual for more details on how to upgrade your CIM or contact your system administrator.',
  0x10070001:
    'Cannot switch to a different USB profile. Virtual Media connections are currently active. Please close all the Virtual Media connections and try again.',
  0x11070002: 'The currently active profile is different than the designated preferred profile  for this target.',
  0x10070003: 'Cannot switch to the specified USB Profile. This profile is not applicable for the connected CIM.',
  0x10040001:
    'There was a problem in the communication. Please try again. If you receive this error repeatedly. Contact Raritan technical support for assistance.',
  0x10040002:
    'There was a problem communicating with this device. Please update your client application. If you receive this error repeatedly, contact Raritan techincal support for assistance.',
  0x10040003:
    'There was a problem communicating with this device. Please update your client application. If you receive this error repeatedly, contact Raritan techincal support for assistance.',
  0x10040004:
    'There was a problem in the communication. Please try again. If you receive this error repeatedly. Contact Raritan technical support for assistance.',
  0x10060001: 'SSL connection enforced by the device, but unencrypted connection detected. Please reconnect using SSL.',
  0x1002000a: 'Communication Error. Failed to connect to target.',
  0x12060002: 'Client has been disconnected from target.',
  0x00002711: 'Invalid message from server. Please see logs (if enabled) for details',
};
