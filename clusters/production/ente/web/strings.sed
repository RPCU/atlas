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
s#"auth_check_inbox":"[^"]*"#"auth_check_inbox":"Confirm with RPCU"#
s#"auth_verification_code_sent_to":"[^"]*"#"auth_verification_code_sent_to":"Sign in with your RPCU account to get the code for <a>{{email}}</a>"#
s#"check_inbox_hint":"[^"]*"#"check_inbox_hint":"The code proves this email belongs to your RPCU account."#
s#"verification_code":"[^"]*"#"verification_code":"RPCU code"#
