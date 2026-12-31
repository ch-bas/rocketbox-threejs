// A second route: going here takes the viewer off the page, and its clean-up
// frees everything the avatar had on the GPU.
export default function About() {
  return <p>The avatar is gone, and its geometries and textures with it. Go back to load it again.</p>;
}
