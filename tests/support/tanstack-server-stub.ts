export const getRequest = () => {
  throw new Error("No TanStack request in the fixture");
};

export default {
  fetch: () => new Response("Not found", { status: 404 }),
};
