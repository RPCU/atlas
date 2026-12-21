# frozen_string_literal: true

# atlas patch (mounted from ConfigMap dawarich-patches, see AGENTS.md):
# self-hosted Wrapped shares this instance's public page (/shared/digest/<uuid>)
# instead of the dawarich.app marketing link, and shows the "Public link" switch
# and "New link" button that upstream reserves for the cloud. The share partials
# are rewritten from the image's own copies at boot, so upstream changes carry
# over; a substitution that no longer matches is logged and left out.
# Re-check on every Dawarich upgrade.

Rails.application.config.to_prepare do
  Users::WrappedHelper.module_eval do
    def wrapped_sticker_url(digest)
      shared_users_digest_url(digest.sharing_uuid) if digest.public_accessible?
    end
  end
end

ATLAS_WRAPPED_SUBS = {
  '_share_panel.html.erb' => [
    ['<% if DawarichSettings.self_hosted? && digest.public_accessible? %>', '<% if false %>'],
    ['<% unless DawarichSettings.self_hosted? %>', '<% if true %>']
  ],
  '_share_link.html.erb' => [
    ['digest.public_accessible? && !DawarichSettings.self_hosted?', 'digest.public_accessible?']
  ]
}.freeze

def atlas_wrapped_views(root)
  src = Rails.root.join('app/views/users/wrapped')
  dst = root.join('users/wrapped')
  FileUtils.mkdir_p(dst)
  ATLAS_WRAPPED_SUBS.each do |file, subs|
    text = File.read(src.join(file))
    subs.each do |from, to|
      if text.include?(from)
        text = text.sub(from, to)
      else
        Rails.logger.warn("atlas patch: #{file} changed upstream, '#{from}' not found")
      end
    end
    File.write(dst.join(file), text)
  end
  root
end

Rails.application.config.after_initialize do
  ActionController::Base.prepend_view_path(atlas_wrapped_views(Rails.root.join('tmp/atlas_views')))
end
