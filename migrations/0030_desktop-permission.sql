UPDATE connections SET permissions=json_set(permissions, '$.desktop', json('false')), requested_permissions=json_set(requested_permissions, '$.desktop', json('false'));
UPDATE device_accounts SET permissions=json_set(permissions, '$.desktop', json('false')) WHERE permissions IS NOT NULL;
