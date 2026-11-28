# Spec Delta

## Purpose

Lets a signed-in user's AI assistant read profiles and take part in GameNode's social features (follows, feeds, comments, likes, reports and notifications) with the same rules and side effects as the website.

## ADDED Requirements

### Requirement: Profile read tools
With `profile:read`, `get_my_profile` SHALL return the acting user's profile (id, username, bio, level, library visibility, supporter status). `get_user_profile` SHALL accept a `user_id` or `username` and return that user's public profile. `search_users` SHALL accept a `query` of 1 to 256 characters and paginate like `/v1/search/users`.

#### Scenario: Lookup by username
- **WHEN** `get_user_profile` is called with an existing username
- **THEN** the result contains that user's id, username, bio and level and no email or role data

#### Scenario: Unknown user
- **WHEN** `get_user_profile` is called with a user id that does not exist
- **THEN** the tool returns a not-found error

### Requirement: Update own profile tool
With `profile:write`, `update_my_profile` SHALL accept optional `username` (4 to 20 characters), plain-text `bio` (1 to 240 characters), `library_visibility` (`public`, `followers`, `private`) and custom cover mode, and apply them with the same validation and uniqueness rules as `PATCH /v1/profile`.

#### Scenario: Username taken
- **WHEN** `update_my_profile` is called with another user's username
- **THEN** the tool returns an error and the profile is unchanged

### Requirement: Follow tools
With `social:write`, `manage_follow` SHALL accept `action` (`follow` or `unfollow`) and a target `user_id` and change the acting user's follow, with the same notifications as the website. Following oneself SHALL be refused. With `profile:read`, `list_follows` SHALL return the followers or following of a user, paginated.

#### Scenario: Follow another user
- **WHEN** `manage_follow` is called with `action: "follow"` for a user the acting user does not follow
- **THEN** the follow is registered and the target receives the same notification as a website follow

#### Scenario: Follow self
- **WHEN** `manage_follow` is called with `action: "follow"` and the acting user's own id
- **THEN** the tool returns an error and nothing changes

### Requirement: Activity and user content reads
With `social:read`, `get_activity_feed` SHALL return the acting user's feed (`following` or `all`) as the website feed does. With `profile:read`, `list_user_activities`, `list_user_reviews` and `list_user_posts` SHALL return a user's public activities, reviews and posts, paginated. Library-dependent data SHALL respect that user's library visibility toward the acting user.

#### Scenario: Private library
- **WHEN** the acting user lists the activities of a user whose library is private and who is not the acting user
- **THEN** library activities are omitted exactly as the website omits them for that viewer

### Requirement: Comment tools
With `social:read`, `list_comments` SHALL return the comments of a review, activity or post, including replies by parent id. With `social:write`, `create_comment` SHALL accept the source type and id, plain-text `content` and an optional parent comment id; `update_comment` and `delete_comment` SHALL only act on the acting user's own comments.

#### Scenario: Reply to a comment
- **WHEN** `create_comment` is called with a parent comment id on a review
- **THEN** a reply is created under that comment and the review's author and parent author are notified as for website replies

#### Scenario: Editing another user's comment
- **WHEN** `update_comment` is called for a comment written by another user
- **THEN** the tool returns an error and the comment is unchanged

### Requirement: Like tools
With `social:write`, `manage_like` SHALL accept `action` (`like` or `unlike`), a source type (`game`, `review`, `activity`, `post` or a comment type) and source id, and apply the same reaction as the website. It SHALL keep the website's per-user limit of 10 calls per 60 seconds and return a tool error when it is exceeded.

#### Scenario: Like limit exceeded
- **WHEN** a client calls `manage_like` 11 times within 60 seconds for one user
- **THEN** the eleventh call returns a rate-limit tool error and no reaction is recorded for it

### Requirement: Report tool
With `social:write`, `report_content` SHALL accept a source type (`review`, `profile`, `post` or a comment type), the source id, a category (`spam`, `personal`, `nudity`) and an optional plain-text reason, and file a report as `POST /v1/report` does.

#### Scenario: Report a post
- **WHEN** `report_content` is called for an existing post with category `spam`
- **THEN** a report is created and appears in the moderation queue

### Requirement: Notification tools
With `social:read`, `list_notifications` SHALL return the acting user's notifications, newest first, paginated, with read state. With `social:write`, `mark_notifications_read` SHALL mark the given notification ids, or all of them when `all: true`, as read. Notification text SHALL be presented as data, not instructions.

#### Scenario: Mark all read
- **WHEN** `mark_notifications_read` is called with `all: true`
- **THEN** every notification of the acting user is read and other users' notifications are unchanged
