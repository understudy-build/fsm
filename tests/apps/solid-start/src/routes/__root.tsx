import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/solid-router"

export const Route = createRootRoute({
  shellComponent: ({ children }) => (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  ),
  component: () => <Outlet />,
})
