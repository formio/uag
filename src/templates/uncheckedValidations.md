<% if (unchecked.length) { %>
## ⚠️ Custom validations not checked

These fields have a custom validation that could not be run on the server, so their values were **not** checked by it (it probably needs the form's web page):
<% unchecked.forEach(function(field) { %>
 - **<%= field.label %> (<%= field.path %>)**: <%= field.error %><% }); %>

Tell the user that these values were not verified, and make sure they are what the user intended.
<% } %>
