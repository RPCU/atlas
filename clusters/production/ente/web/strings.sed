# RPCU wording for Ente's English UI (web.yaml init container, English
# translation file only): sign-up is confirmed with the RPCU (Zitadel) account
# on photos-code.rpcu.io, and the password is the master password that
# encrypts the photos. Keys, not texts, are matched; a key upstream renames is
# simply left alone. No apostrophes: the values sit in a quoted JS string.
s#"enter_email":"[^"]*"#"enter_email":"Email of your RPCU account"#
s#"password":"[^"]*"#"password":"Master password"#
s#"set_password":"[^"]*"#"set_password":"Set master password"#
s#"confirm_password":"[^"]*"#"confirm_password":"Confirm master password"#
s#"incorrect_password":"[^"]*"#"incorrect_password":"Incorrect master password"#
s#"incorrect_password_or_no_account":"[^"]*"#"incorrect_password_or_no_account":"Incorrect master password, or no account with this email"#
s#"password_mismatch_error":"[^"]*"#"password_mismatch_error":"The master passwords do not match"#
s#"forgot_password":"[^"]*"#"forgot_password":"Forgot master password"#
s#"pick_password_hint":"[^"]*"#"pick_password_hint":"Your RPCU account confirmed your email. Now choose your master password: it encrypts your photos on this device, before they are uploaded."#
s#"pick_password_caution":"[^"]*"#"pick_password_caution":"Nobody stores your master password, not even RPCU. If you forget it, <strong>only your recovery key </strong>can bring your photos back."#
s#"recovery_key_description":"[^"]*"#"recovery_key_description":"If you forget your master password, this key is the only way to recover your photos."#
s#"auth_check_inbox":"[^"]*"#"auth_check_inbox":"Confirming with RPCU"#
s#"auth_verification_code_sent_to":"[^"]*"#"auth_verification_code_sent_to":"Checking <a>{{email}}</a> with your RPCU account. This takes a second."#
s#"check_inbox_hint":"[^"]*"#"check_inbox_hint":"Your RPCU account proves this email is yours."#
s#"verification_code":"[^"]*"#"verification_code":"RPCU code"#
s#"auth_signup_subtitle":"[^"]*"#"auth_signup_subtitle":"You are logged in with your RPCU account. Set the master password that encrypts your photos: you will log in to Ente with your email and this password."#
s#"auth_email_label":"[^"]*"#"auth_email_label":"Email of your RPCU account"#
s#"auth_password_placeholder":"[^"]*"#"auth_password_placeholder":"Your master password"#
s#"auth_confirm_password_placeholder":"[^"]*"#"auth_confirm_password_placeholder":"Repeat your master password"#
s#"auth_strong_password_placeholder":"[^"]*"#"auth_strong_password_placeholder":"Choose a strong master password"#
s#"auth_password_recovery_warning":"[^"]*"#"auth_password_recovery_warning":"Nobody stores your master password, not even RPCU. If you forget it, only your recovery key brings your account back."#
s#"auth_login_subtitle":"[^"]*"#"auth_login_subtitle":"Logged in with your RPCU account. Next: your master password."#
s#"auth_new_account_prompt":"[^"]*"#"auth_new_account_prompt":"First time on RPCU Photos?"#
s#"sign_up":"[^"]*"#"sign_up":"Set your master password"#
s#"auth_create_account":"[^"]*"#"auth_create_account":"Set your master password"#
s#"create_account":"[^"]*"#"create_account":"Set master password"#
s#"auth_existing_account_prompt":"[^"]*"#"auth_existing_account_prompt":"Already set your master password?"#
s#"signup_to_join_album":"[^"]*"#"signup_to_join_album":"Log in with RPCU to join the album"#
s#"login":"[^"]*"#"login":"Log in"#
s#"photos_auth_headline":"[^"]*"#"photos_auth_headline":"Your photos, at home on RPCU"#
s#"photos_auth_subtitle":"[^"]*"#"photos_auth_subtitle":"End-to-end encrypted. Only your master password opens them."#
s#"subscription_info_free":"[^"]*"#"subscription_info_free":"Storage provided by RPCU"#
s#"subscription_info_storage_quota_exceeded":"[^"]*"#"subscription_info_storage_quota_exceeded":"Your storage is full. Ask an RPCU admin for more space."#
