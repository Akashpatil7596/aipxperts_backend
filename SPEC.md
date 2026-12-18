**P R O J E C T R E Q U I R E M E N T S S P E C I F I C A T I O N** 

# **Content Delivery & Publishing Platform** 



## **Objective** 

Build a multi-tenant content management and publishing platform where multiple organizations can independently manage users, content, language variants, approval workflows, and publishing schedules. The solution should demonstrate secure tenant isolation, sound data modelling, reliable business logic, and a functional user interface. 

## **Preferred Tech Stack** 

|**Layer**|**Technology**|
|---|---|
|**Frontend**|Next.js with TypeScript|
|**Backend**|NestJS with TypeScript and REST APIs|
|**Database**|MongoDB with Mongoose|
|**Authentication**|JWT-based authentication|
|**Validation / UI**|class-validator (or equivalent), Tailwind CSS or similar|



## **User Roles** 

|**Role**|**Typical permissions**|
|---|---|
|**Super Admin**|Manage tenants and platform-level configuration. Switch between tenants<br>and access tenant data through authorized platform-level controls.|
|**Tenant Admin**|Manage members, roles, permissions, and content settings within their<br>assigned tenant only.|
|**Editor**|Create and edit content, manage language variants, and submit versions<br>for review within their assigned tenant.|
|**Reviewer**|Review submitted versions and approve or reject them with a reason within<br>their assigned tenant.|
|**Publisher**|Publish approved versions, schedule publication, cancel schedules, and<br>unpublish where permitted within their assigned tenant.|



Content Delivery & Publishing Platform  ·  Project Requirements Specification 

**Page 1 of 5** 

**Content Delivery & Publishing Platform** 

Project Requirements Specification 

## **Authentication & Tenant Access** 

- Users log in using email and password; successful authentication returns a JWT. 

- Only Super Admin users can switch between tenants. 

- Tenant Admins, Editors, Reviewers, Publishers, and other tenant users must be associated with only one tenant and cannot switch tenants. 

- The backend must derive and validate the active tenant context for every tenant-scoped request. 

- Protect application routes and APIs from unauthenticated users. 

- Enforce role and permission checks on the backend; hiding frontend actions alone is not sufficient. 

- Provide logout functionality and handle expired or invalid tokens. 

## **Core Features** 

- **1 Tenant & Role Management** 

- Create or seed at least two tenants and users with different tenant memberships. 

- Support tenant-specific roles and configurable permissions for content, approval, and publishing actions. 

- A user's role and permissions must apply only within their assigned tenant. Super Admin has platform-level access. 

- Prevent users from reading or modifying records belonging to a tenant they are not authorized to access. 

### **2 Content Management** 

- Create, view, update, search, filter, and delete content where permitted. 

- Each content item should include title, slug, body/description, content type, category, tenant, creator, timestamps, and status. 

- Support pagination, sorting, and status/language filters. 

- Validate required fields and prevent duplicate slugs within the relevant tenant and language scope. 

### **3 Content Versioning** 

- Create a new immutable version whenever an editor saves a meaningful content update. 

- Record version number, content snapshot, author, and timestamp. 

- Display version history and allow authorized users to restore an older version. 

- Restoration must create a new version; it must not overwrite or delete historical versions. 

- A draft update must not silently change the currently published version. 

Content Delivery & Publishing Platform  ·  Project Requirements Specification 

**Page 2 of 5** 

**Content Delivery & Publishing Platform** 

Project Requirements Specification 

### **4 Approval Workflow** 

- Editors can submit a content version for review. 

- Reviewers can approve or reject a submitted version; rejection requires a reason. 

- Track reviewer, decision, comments/reason, and decision timestamp. 

- Only an approved version may be published or scheduled for publishing. 

- Apply the configured self-approval rule (default: an editor cannot approve their own submission). 

### **5 Scheduled Publishing** 

- Publishers can schedule an approved version for a future date and time. 

- Provide a background scheduling mechanism (for example, a NestJS scheduled worker or queue). 

- Revalidate approval and version state immediately before publishing. 

- Support cancellation and record publication history. 

- Make publishing idempotent so duplicate worker runs or simultaneous requests do not publish the same version twice. 

### **6 Localization** 

- Allow language variants to be linked to a common content item or translation group. 

- Track content versions, approval status, and publication status independently for each language. 

- Allow users to filter and view content by language. 

- Publishing one language must not automatically publish another language. 

### **7 Dashboard & Audit Logs** 

- Show totals for drafts, pending approvals, approved, published, and scheduled content. 

- Record key actions such as content changes, restoration, approval/rejection, scheduling, publishing, and role/permission changes. 

- Audit records should identify the tenant, actor, action, target record, and timestamp. 

## **Frontend Requirements** 

- Login page and tenant selection/switching experience for Super Admin users only. 

- Super Admin can switch between tenants using a tenant selector and access the selected tenant's authorized management views. 

- Tenant Admins, Editors, Reviewers, Publishers, and all other tenant users must have access to only their assigned tenant. Do not show a tenant-switching option to these users. 

- Dashboard with content and workflow summary. 

- Content list with search, filters, pagination, and status. 

Content Delivery & Publishing Platform  ·  Project Requirements Specification 

**Page 3 of 5** 

**Content Delivery & Publishing Platform** 

Project Requirements Specification 

- Content create/edit screen with language selection. 

- Version history view and restore action. 

- Approval queue with approve/reject actions and rejection reason. 

- Scheduling controls and publication status/history. 

- User/role management screen or a clearly demonstrated permission-aware interface. 

- Responsive layout with loading, empty, validation, and error states. 

## **Important Business Rules & Edge Cases** 

|**Rule**|**Expected behaviour**|
|---|---|
|**Tenant isolation**|Changing a content ID in a request must not allow access to another<br>tenant's record.|
|**Tenant switching**|Only Super Admin can switch tenants. A tenant user must remain<br>within their single assigned tenant, even if they manipulate request<br>parameters or frontend state.|
|**Published version**<br>**protection**|Editing a published article creates a draft version while the live<br>version remains unchanged until the new version is approved and<br>published.|
|**Approval security**|Users without review permission cannot approve or reject;<br>self-approval is blocked by default.|
|**Revoked approval**|If approval is revoked or the scheduled version is no longer eligible,<br>the scheduler must skip publication.|
|**Concurrent publishing**|Two simultaneous publish attempts must result in one effective<br>publication and consistent audit/history records.|
|**Translation independence**|An approved English version may be published while its Portuguese<br>translation remains in review.|
|**Version restoration**|Restoring version 1 when version 3 is current creates version 4<br>containing version 1's snapshot.|



Content Delivery & Publishing Platform  ·  Project Requirements Specification 

**Page 4 of 5** 

**Content Delivery & Publishing Platform** 

Project Requirements Specification 

## **Frontend Requirements – Expected Screens** 

- **01** Login screen. 

   - **02** Super Admin tenant management and tenant-switching interface. 

- **03** Tenant dashboard showing content and workflow statistics. 

   - **04** Content listing and content editor. 

- **05** Version history and restore interface. 

   - **06** Approval queue and review interface. 

- **07** Scheduling and publication history **08** Tenant user and role management interface. interface, visible only to authorized users. 

## **Submission Requirements** 

- Git repository containing frontend and backend source code. 

- README with setup instructions, environment variables, and run commands. 

- API documentation (Swagger/OpenAPI preferred). 

- Test login credentials for the roles and tenant access implemented. 

- Brief explanation of architecture, assumptions, and key design decisions. 

- List of completed features, known limitations, and features left incomplete. 

Content Delivery & Publishing Platform  ·  Project Requirements Specification 

**Page 5 of 5** 

