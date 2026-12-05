DROP TRIGGER guest_connection_cancelled_grant;
ALTER TABLE device_enrollments DROP COLUMN connection_request_id;
DROP TABLE grant_folders;
DROP TABLE grant_permissions;
DROP TABLE grants;
DROP TABLE connection_requests;
DROP TABLE pairings;
DROP TABLE account_agents;
DROP TABLE app_user_accounts;
