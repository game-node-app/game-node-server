"""Check CMS delivery, preview and MCP editor roles with disposable accounts."""
import base64
import json
import os
import secrets
import urllib.error
import urllib.request

base = os.environ['CMS_URL'].rstrip('/')

def request(method, path, body=None, token=None, content_type='application/json'):
    headers = {'Content-Type': content_type}
    if token:
        headers['Authorization'] = 'Bearer ' + token
    data = body if isinstance(body, bytes) else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            raw = response.read()
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read() or b'null')

png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
boundary = 'blog-role-check'
head = f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="check.png"\r\nContent-Type: image/png\r\n\r\n'.encode()
tail = (f'\r\n--{boundary}\r\nContent-Disposition: form-data; name="title"\r\n\r\nRole check\r\n'
    + f'--{boundary}\r\nContent-Disposition: form-data; name="description"\r\n\r\nRole check image\r\n--{boundary}--\r\n').encode()
payload = head + png + tail

status, body = request('POST', '/auth/login', {'email': os.environ['CMS_ADMIN_EMAIL'], 'password': os.environ['CMS_ADMIN_PASSWORD']})
assert status == 200, 'Admin login failed'
admin = body['data']['access_token']


def check_editor(name, token, role):
    tag = 'role-check-' + secrets.token_hex(4)
    article = translation = link = file = None
    try:
        status, body = request('POST', '/items/blog_articles', {'profile_user_id': 'role-check'}, token)
        assert status == 200, (name, 'create article', body)
        article = body['data']['id']
        status, body = request('POST', '/items/blog_translations', {'article_id': article, 'locale': 'en', 'status': 'draft', 'title': 'Role check draft'}, token)
        assert status == 200, (name, 'save draft', body)
        translation = body['data']['id']
        assert request('PATCH', '/items/blog_translations/' + translation, {'excerpt': 'Role check'}, token)[0] == 200, (name, 'update draft')
        status, body = request('POST', '/items/blog_tags', {'id': tag, 'name': 'Role check'}, token)
        assert status == 200, (name, 'create tag', body)
        status, body = request('POST', '/items/blog_article_tags', {'article_id': article, 'tag_id': tag}, token)
        assert status == 200, (name, 'link tag', body)
        link = body['data']['id']
        status, body = request('POST', '/files', payload, token, 'multipart/form-data; boundary=' + boundary)
        assert status == 200, (name, 'upload file', body)
        file = body['data']['id']
        assert request('GET', '/files/' + file, token=token)[0] == 200, (name, 'read file')
        assert request('POST', '/users', {'email': 'denied-' + secrets.token_hex(4) + '@example.com'}, token)[0] == 403, (name, 'create user')
        assert request('PATCH', '/roles/' + role, {'name': 'denied'}, token)[0] == 403, (name, 'change role')
        assert request('DELETE', '/items/blog_article_tags/' + str(link), token=token)[0] == 204, (name, 'delete tag link')
        link = None
        assert request('DELETE', '/items/blog_translations/' + translation, token=token)[0] == 204, (name, 'delete draft')
        translation = None
        assert request('DELETE', '/items/blog_articles/' + article, token=token)[0] == 204, (name, 'delete article')
        article = None
    finally:
        if link is not None:
            request('DELETE', '/items/blog_article_tags/' + str(link), token=admin)
        if translation is not None:
            request('DELETE', '/items/blog_translations/' + translation, token=admin)
        if article is not None:
            request('DELETE', '/items/blog_articles/' + article, token=admin)
        if file is not None:
            request('DELETE', '/files/' + file, token=admin)
        request('DELETE', '/items/blog_tags/' + tag, token=admin)


editor_role = None
for name in ['Blog delivery', 'Blog preview', 'MCP Editor']:
    status, body = request('GET', '/roles?filter[name][_eq]=' + name.replace(' ', '%20'), token=admin)
    assert status == 200 and len(body['data']) == 1, 'Role is missing'
    role = body['data'][0]['id']
    if name == 'MCP Editor':
        editor_role = role
    password = secrets.token_urlsafe(24)
    email = 'blog-check-' + secrets.token_hex(8) + '@example.com'
    status, body = request('POST', '/users', {'email': email, 'password': password, 'role': role, 'status': 'active'}, admin)
    assert status == 200, body
    user = body['data']['id']
    try:
        status, body = request('POST', '/auth/login', {'email': email, 'password': password})
        assert status == 200, body
        token = body['data']['access_token']
        for collection in ['blog_articles', 'blog_translations', 'blog_tags', 'blog_article_tags']:
            assert request('GET', '/items/' + collection + '?limit=1', token=token)[0] == 200, (name, collection)
        if name == 'MCP Editor':
            check_editor(name, token, role)
        else:
            assert request('POST', '/items/blog_articles', {'profile_user_id': 'must-not-write'}, token)[0] == 403, name
        assert request('GET', '/items/blog_translations?limit=1')[0] in (401, 403)
    finally:
        assert request('DELETE', '/users/' + user, token=admin)[0] == 204
if os.environ.get('BLOG_CMS_EDITOR_TOKEN'):
    check_editor('provisioned MCP Editor', os.environ['BLOG_CMS_EDITOR_TOKEN'], editor_role)
    print('PASS: delivery and preview can only read, the MCP Editor role and provisioned token can write drafts, files and tags, delete articles, and cannot manage CMS users or roles')
else:
    print('PASS: delivery and preview can only read, the MCP Editor role can write drafts, files and tags, delete articles, and cannot manage CMS users or roles (set BLOG_CMS_EDITOR_TOKEN to also check the provisioned token)')
